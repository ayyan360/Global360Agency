import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { resetDatabase, createUser, agentFor, closeDb } from './helpers.js';
import { SiteSetting } from '../src/models/index.js';

describe('Public course outline', () => {
  let admin;
  let student;

  before(async () => {
    await resetDatabase();
    admin = await agentFor(await createUser('admin'));
    student = await agentFor(await createUser('student'));
  });
  after(closeDb);

  it('returns an empty outline list before administrators upload images', async () => {
    const metadata = await student.get('/api/course-outlines');
    assert.equal(metadata.status, 200);
    assert.deepEqual(metadata.body.data, []);

    await SiteSetting.create({
      key: 'courseOutline',
      value: {
        items: [
          { id: '00000000-0000-4000-8000-000000000001', title: 'Web Development', storageKey: 'web.png', mimeType: 'image/png', updatedAt: '2026-12-01T00:00:00.000Z' },
          { id: '00000000-0000-4000-8000-000000000002', title: 'Graphic Design', storageKey: 'graphic.png', mimeType: 'image/png', updatedAt: '2026-12-01T00:00:00.000Z' },
          { id: '00000000-0000-4000-8000-000000000003', title: 'Software Engineering', type: 'internship', storageKey: 'internship.png', mimeType: 'image/png', updatedAt: '2026-12-01T00:00:00.000Z' },
        ],
      },
    });
    const multiple = await student.get('/api/course-outlines');
    assert.deepEqual(multiple.body.data.map((outline) => outline.title), ['Web Development', 'Graphic Design', 'Software Engineering']);
    assert.deepEqual(multiple.body.data.map((outline) => outline.type), ['course', 'course', 'internship']);
    await SiteSetting.destroy({ where: { key: 'courseOutline' } });

    const image = await student.get('/api/course-outlines/00000000-0000-4000-8000-000000000000/image');
    assert.equal(image.status, 404);
  });

  it('restricts uploads to administrators and rejects non-image files', async () => {
    const denied = await student.post('/api/admin/course-outlines')
      .field('title', 'Web Development')
      .attach('file', Buffer.from('not an image'), { filename: 'outline.png', contentType: 'image/png' });
    assert.equal(denied.status, 403);

    const invalid = await admin.post('/api/admin/course-outlines')
      .field('title', 'Web Development')
      .attach('file', Buffer.from('not an image'), { filename: 'outline.png', contentType: 'image/png' });
    assert.equal(invalid.status, 422);
    assert.match(invalid.body.error.message, /valid PNG, JPEG, or WebP/);
  });
});
