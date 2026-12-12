import { useState } from 'react';
import { CalendarClock, ExternalLink, Trash2 } from 'lucide-react';
import { api } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import { Button, Input } from '../common/ui.jsx';
import { formatDate, formatDateTime } from '../../utils/format.js';

export function CourseLiveScheduleManager({ course, onChanged }) {
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [batchStartDate, setBatchStartDate] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [meetingUrl, setMeetingUrl] = useState('');
  const [busy, setBusy] = useState(false);

  const addSession = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post(`/admin/courses/${course.id}/live-sessions`, {
        title,
        startsAt: new Date(startsAt).toISOString(),
        batchStartDate,
        durationMinutes: Number(durationMinutes),
        meetingUrl,
      });
      setTitle('');
      setStartsAt('');
      setBatchStartDate('');
      setMeetingUrl('');
      toast.success('Live class added to the course schedule.');
      onChanged();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };

  const removeSession = async (session) => {
    setBusy(true);
    try {
      await api.delete(`/admin/courses/${course.id}/live-sessions/${session.id}`);
      toast.success('Live class removed.');
      onChanged();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Live class schedule</h2>
        <p className="mt-1 text-sm text-muted">Schedule each class for a cohort starting on the 1st or 16th of a month. The first class must be on the batch start date. Batch dates use Asia/Karachi; class times are entered in your local timezone. Eligible learners see only their cohort links.</p>
        {Number(course.liveCourseFee) <= 0 && (
          <p className="mt-3 rounded-lg bg-warning-light p-3 text-sm text-amber-700">
            Premium subscribers can select live learning. Set a positive live-course fee under course Details to allow standalone purchases.
          </p>
        )}
      </div>
      <form onSubmit={addSession} className="grid gap-4 rounded-xl border border-line p-4 md:grid-cols-2">
        <Input label="Class title" required value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} />
        <Input label="Batch start / first class date" type="date" required value={batchStartDate} onChange={(event) => setBatchStartDate(event.target.value)} hint="Cohorts start on the 1st or 16th." />
        <label className="block text-sm font-medium">
          Starts at (your local time)
          <input required type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} className="mt-1.5 h-11 w-full rounded-[10px] border border-line bg-white px-3 text-sm focus:border-primary focus:outline-none focus:ring-3 focus:ring-primary/15" />
        </label>
        <Input label="Duration (minutes)" type="number" min={15} max={480} required value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} />
        <Input label="Google Meet link" type="url" required placeholder="https://meet.google.com/..." value={meetingUrl} onChange={(event) => setMeetingUrl(event.target.value)} />
        <div className="md:col-span-2"><Button type="submit" icon={CalendarClock} loading={busy}>Add class to schedule</Button></div>
      </form>
      {course.liveSessions?.length ? (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {course.liveSessions.map((session) => (
            <li key={session.id} className="flex flex-wrap items-center gap-3 p-4">
              <CalendarClock className="size-5 shrink-0 text-primary" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{session.title}</p>
                <p className="text-xs font-semibold text-primary">{session.batchStartDate ? `Batch starting ${formatDate(session.batchStartDate)}` : 'Legacy session · visible to all batches'}</p>
                <p className="text-sm text-muted">{formatDateTime(session.startsAt)} · {session.durationMinutes} minutes</p>
                <a href={session.meetingUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-primary hover:underline">Open Meet link <ExternalLink className="size-3" /></a>
              </div>
              <Button type="button" size="sm" variant="danger-outline" icon={Trash2} disabled={busy} onClick={() => removeSession(session)}>Remove</Button>
            </li>
          ))}
        </ul>
      ) : <p className="rounded-xl bg-primary-50 p-4 text-sm text-muted">No live classes have been scheduled yet.</p>}
    </div>
  );
}
