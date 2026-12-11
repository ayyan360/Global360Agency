import { randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import { sequelize, SiteSetting } from '../models/index.js';
import { badRequest, notFound, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { audit } from './auditService.js';
import { generateStorageKey, requireStorage } from './storage/index.js';

const SETTING_KEY = 'courseOutline';
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function storedOutlines(value) {
  if (Array.isArray(value?.items)) return value.items;
  if (value?.storageKey && ALLOWED_IMAGE_TYPES.has(value.mimeType)) {
    return [{
      id: 'legacy',
      title: 'Course Outline',
      storageKey: value.storageKey,
      mimeType: value.mimeType,
      updatedAt: value.updatedAt,
    }];
  }
  return [];
}

function serializeOutline(outline) {
  const updatedAt = outline.updatedAt ? new Date(outline.updatedAt).toISOString() : null;
  const version = updatedAt ? `?v=${encodeURIComponent(updatedAt)}` : '';
  return {
    id: outline.id,
    title: outline.title,
    type: outline.type === 'internship' ? 'internship' : 'course',
    imageUrl: `/course-outlines/${outline.id}/image${version}`,
    updatedAt,
  };
}

export async function listCourseOutlines() {
  const setting = await SiteSetting.findByPk(SETTING_KEY);
  return storedOutlines(setting?.value).map(serializeOutline);
}

export async function uploadCourseOutline(admin, { title, type = 'course' }, file, { ip } = {}) {
  if (!file || !Buffer.isBuffer(file.buffer)) throw badRequest('Choose an outline image to upload.');
  if (!file.size || file.size > MAX_IMAGE_BYTES) throw unprocessable('Outline images must be between 1 byte and 10 MB.');

  const normalizedTitle = String(title || '').trim();
  if (!normalizedTitle || normalizedTitle.length > 120) {
    throw unprocessable('Enter an outline title up to 120 characters.');
  }

  const detected = await fileTypeFromBuffer(file.buffer);
  if (!detected || !ALLOWED_IMAGE_TYPES.has(detected.mime)) {
    throw unprocessable('Upload a valid PNG, JPEG, or WebP image.');
  }

  const storage = requireStorage();
  const id = randomUUID();
  const storageKey = generateStorageKey(type === 'internship' ? 'internship-outlines' : 'course-outlines', detected.ext);
  await SiteSetting.findOrCreate({
    where: { key: SETTING_KEY },
    defaults: { value: { items: [] }, updatedBy: admin.id },
  });
  await storage.put(storageKey, file.buffer, detected.mime);

  const outline = {
    id,
    title: normalizedTitle,
    type,
    storageKey,
    mimeType: detected.mime,
    updatedAt: new Date().toISOString(),
  };
  try {
    await sequelize.transaction(async (transaction) => {
      const current = await SiteSetting.findByPk(SETTING_KEY, { transaction, lock: transaction.LOCK.UPDATE });
      const items = storedOutlines(current?.value);
      await SiteSetting.upsert({
        key: SETTING_KEY,
        value: { items: [...items, outline] },
        updatedBy: admin.id,
        updatedAt: new Date(),
      }, { transaction });
      await audit({
        actorId: admin.id,
        action: 'course_outline.image_uploaded',
        entityType: 'SiteSetting',
        metadata: { title: normalizedTitle, type, mimeType: detected.mime, sizeBytes: file.size },
        ip,
        transaction,
      });
    });
  } catch (error) {
    await storage.remove(storageKey).catch((cleanupError) => logger.warn({ cleanupError, storageKey }, 'Course outline upload cleanup failed'));
    throw error;
  }

  return serializeOutline(outline);
}

export async function deleteCourseOutline(admin, id, { ip } = {}) {
  const storage = requireStorage();
  let removed;
  await sequelize.transaction(async (transaction) => {
    const current = await SiteSetting.findByPk(SETTING_KEY, { transaction, lock: transaction.LOCK.UPDATE });
    const items = storedOutlines(current?.value);
    removed = items.find((item) => item.id === id);
    if (!removed) throw notFound('Course outline not found.');

    const remaining = items.filter((item) => item.id !== id);
    if (remaining.length) {
      await current.update({ value: { items: remaining }, updatedBy: admin.id }, { transaction });
    } else {
      await current.destroy({ transaction });
    }
    await audit({
      actorId: admin.id,
      action: 'course_outline.image_deleted',
      entityType: 'SiteSetting',
      metadata: { title: removed.title, type: removed.type === 'internship' ? 'internship' : 'course' },
      ip,
      transaction,
    });
  });

  await storage.remove(removed.storageKey).catch((error) => logger.warn({ error, storageKey: removed.storageKey }, 'Deleted course outline cleanup failed'));
  return { deleted: true };
}

export async function getCourseOutlineImage(id) {
  const setting = await SiteSetting.findByPk(SETTING_KEY);
  const outline = storedOutlines(setting?.value).find((item) => item.id === id);
  if (!outline || !ALLOWED_IMAGE_TYPES.has(outline.mimeType)) {
    throw notFound('Course outline image not found.');
  }

  const storage = requireStorage();
  let stream;
  try {
    stream = await storage.getStream(outline.storageKey);
  } catch (error) {
    if (error.code === 'ENOENT' || error.name === 'NoSuchKey' || error.$metadata?.httpStatusCode === 404) {
      throw notFound('Course outline image is no longer available.');
    }
    throw error;
  }
  return { stream, mimeType: outline.mimeType };
}
