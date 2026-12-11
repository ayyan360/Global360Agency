import { randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { Course } from '../models/index.js';
import { badRequest, forbidden, notFound, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { audit } from './auditService.js';
import { canManageCourse } from './courseService.js';
import { requireStorage } from './storage/index.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export async function uploadCourseThumbnail(user, courseId, file, { ip } = {}) {
  const course = await Course.findByPk(courseId);
  if (!course) throw notFound('Course not found.');
  if (!canManageCourse(user, course)) throw forbidden();
  if (!file || !Buffer.isBuffer(file.buffer)) throw badRequest('Choose a course thumbnail image to upload.');
  if (!file.size || file.size > MAX_IMAGE_BYTES) {
    throw unprocessable('Course thumbnail images must be between 1 byte and 10 MB.');
  }

  const detected = await fileTypeFromBuffer(file.buffer);
  if (!detected || !ALLOWED_IMAGE_TYPES.has(detected.mime)) {
    throw unprocessable('Upload a valid JPEG, PNG, or WebP image.');
  }

  let compressed;
  try {
    compressed = await sharp(file.buffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({ width: 1600, height: 1000, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82, effort: 5 })
      .toBuffer();
  } catch (error) {
    logger.warn({ err: error, courseId }, 'Course thumbnail image could not be processed');
    throw unprocessable('The selected image could not be decoded. Upload a valid JPEG, PNG, or WebP image.');
  }

  const storage = requireStorage();
  const version = randomUUID();
  const storageKey = `course-thumbnails/${course.id}/${version}.webp`;
  const previousStorageKey = thumbnailStorageKey(course.id, course.thumbnailUrl);
  const thumbnailUrl = `/course-thumbnails/${course.id}/${version}`;
  await storage.put(storageKey, compressed, 'image/webp');

  try {
    await course.update({ thumbnailUrl });
  } catch (error) {
    await storage.remove(storageKey).catch((cleanupError) => {
      logger.warn({ err: cleanupError, storageKey }, 'Course thumbnail upload cleanup failed');
    });
    throw error;
  }

  await audit({
    actorId: user.id,
    action: 'course.thumbnail_uploaded',
    entityType: 'Course',
    entityId: course.id,
    metadata: { mimeType: 'image/webp', sizeBytes: compressed.length },
    ip,
  });

  if (previousStorageKey) {
    await storage.remove(previousStorageKey).catch((error) => {
      logger.warn({ err: error, storageKey: previousStorageKey }, 'Previous course thumbnail cleanup failed');
    });
  }

  return { thumbnailUrl, mimeType: 'image/webp', sizeBytes: compressed.length };
}

function thumbnailStorageKey(courseId, thumbnailUrl) {
  const match = new RegExp(`^/course-thumbnails/${courseId}/([0-9a-f-]{36})$`).exec(thumbnailUrl || '');
  return match ? `course-thumbnails/${courseId}/${match[1]}.webp` : null;
}

export async function getCourseThumbnail(courseId, version) {
  const course = await Course.findByPk(courseId, { attributes: ['id', 'thumbnailUrl'] });
  if (!course || course.thumbnailUrl !== `/course-thumbnails/${courseId}/${version}`) {
    throw notFound('Course thumbnail not found.');
  }

  const storage = requireStorage();
  const storageKey = `course-thumbnails/${courseId}/${version}.webp`;
  return {
    stream: await storage.getStream(storageKey),
    mimeType: 'image/webp',
  };
}
