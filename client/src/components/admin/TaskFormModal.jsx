import { useMemo, useState } from 'react';
import { api, apiUrl } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import { Alert, Button, Checkbox, Input, Select, Textarea } from '../common/ui.jsx';
import { Modal } from '../common/Modal.jsx';
import { linesToList, listToLines } from './AdminKit.jsx';
import { formatBytes } from '../../utils/format.js';

const TYPES = [['text', 'Written explanation'], ['repository', 'Repository URL'], ['live', 'Live project URL'], ['file', 'File upload']];
const MAX_TASK_PDF_BYTES = 10 * 1024 * 1024;

/**
 * Create/edit a weekly task slot. Participant release dates are personalized from enrollment.
 */
export function TaskFormModal({ open, onClose, program, task, defaultWeek, defaultSlot, onSaved }) {
  const toast = useToast();
  const weeks = useMemo(() => program?.schedule?.totalWeeks || 12, [program]);
  const [form, setForm] = useState(() => ({
    title: task?.title || '',
    description: task?.description || '',
    instructions: task?.instructions || '',
    requirements: listToLines(task?.requirements),
    acceptanceCriteria: listToLines(task?.acceptanceCriteria),
    skills: (task?.skills || []).join(', '),
    resources: (task?.resources || []).map((r) => `${r.label} | ${r.url}`).join('\n'),
    submissionTypes: task?.submissionTypes || ['text', 'repository', 'live', 'file'],
    maxMarks: task?.maxMarks ?? 10,
    isRequired: task?.isRequired ?? true,
    weekNumber: task?.weekNumber || defaultWeek || 1,
    slotNumber: task?.slotNumber || defaultSlot || 1,
    status: task?.status === 'published' ? 'published' : 'draft',
    changeReason: '',
  }));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [savedTask, setSavedTask] = useState(task || null);
  const [attachmentFile, setAttachmentFile] = useState(null);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const currentTask = savedTask || task;
  const released = currentTask && currentTask.status === 'published' && new Date(currentTask.availableAt) <= new Date();
  const chooseAttachment = (event) => {
    const file = event.target.files?.[0] || null;
    if (file && file.size > MAX_TASK_PDF_BYTES) {
      setAttachmentFile(null);
      setErrors((previous) => ({ ...previous, attachment: 'Choose a PDF no larger than 10 MB.' }));
      event.target.value = '';
      return;
    }
    setErrors((previous) => ({ ...previous, attachment: undefined }));
    setAttachmentFile(file);
  };

  const save = async () => {
    setSaving(true);
    setErrors({});
    let taskCreated = false;
    let saved = currentTask;
    const resources = linesToList(form.resources).map((line) => {
      const [label, url] = line.includes('|') ? line.split('|').map((s) => s.trim()) : [line.trim(), line.trim()];
      return { label, url };
    });
    const body = {
      title: form.title,
      description: form.description,
      instructions: form.instructions,
      requirements: linesToList(form.requirements),
      acceptanceCriteria: linesToList(form.acceptanceCriteria),
      skills: form.skills.split(',').map((s) => s.trim()).filter(Boolean),
      resources,
      submissionTypes: form.submissionTypes,
      maxMarks: Number(form.maxMarks),
      isRequired: form.isRequired,
      ...(currentTask && Number(form.weekNumber) === currentTask.weekNumber && Number(form.slotNumber) === currentTask.slotNumber
        ? {}
        : { weekNumber: Number(form.weekNumber), slotNumber: Number(form.slotNumber) }),
    };
    try {
      if (saved) {
        await api.patch(`/admin/internship-tasks/${saved.id}`, { ...body, changeReason: form.changeReason || undefined });
        if (form.status !== saved.status && !(saved.status === 'archived')) await api.post(`/admin/internship-tasks/${saved.id}/status`, { status: form.status });
      } else {
        const result = await api.post(`/admin/internships/${program.id}/tasks`, { ...body, status: form.status });
        saved = result.data.data;
        taskCreated = true;
        setSavedTask(saved);
      }
      if (attachmentFile) {
        const formData = new FormData();
        formData.append('file', attachmentFile);
        const result = await api.post(`/admin/internship-tasks/${saved.id}/attachment`, formData);
        setSavedTask((previous) => ({ ...(previous || saved), attachment: result.data.data }));
        setAttachmentFile(null);
      }
      toast.success(currentTask ? 'Task updated.' : 'Task created.');
      onSaved();
      onClose();
    } catch (err) {
      const message = taskCreated
        ? `Task created, but the PDF could not be uploaded. ${err.message}`
        : err.message;
      setErrors({ ...(err.fieldErrors?.() || {}), form: message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={currentTask ? 'Edit task' : 'New task'}
      description={program?.title}
      footer={(
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <Button className="w-full sm:w-auto" variant="outline" onClick={onClose}>Cancel</Button>
          <Button className="w-full sm:w-auto" onClick={save} loading={saving}>{currentTask ? 'Save task' : 'Create task'}</Button>
        </div>
      )}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {errors.form && <Alert tone="danger" className="sm:col-span-2">{errors.form}</Alert>}
        <Input label="Title" required className="sm:col-span-2" value={form.title} onChange={set('title')} error={errors.title} />
        <Select label="Program week" value={form.weekNumber} onChange={set('weekNumber')} error={errors.weekNumber}>
          {Array.from({ length: weeks }, (_, index) => <option key={index + 1} value={index + 1}>Week {index + 1}</option>)}
        </Select>
        <Select label="Weekly slot" value={form.slotNumber} onChange={set('slotNumber')} error={errors.slotNumber}>
          {[1, 2, 3].map((slot) => <option key={slot} value={slot}>Slot {slot}</option>)}
        </Select>
        <Input label="Maximum marks" type="number" min={1} max={1000} value={form.maxMarks} onChange={set('maxMarks')} error={errors.maxMarks} />
        <p className="text-xs text-muted sm:col-span-2">Slots are released on staggered working days for each participant. All tasks are due at the end of their week ({program?.scheduleConfig?.dueTime}, {program?.timezone}).</p>
        <Textarea label="Short description" required className="sm:col-span-2" rows={2} value={form.description} onChange={set('description')} error={errors.description} />
        <Textarea label="Instructions" required className="sm:col-span-2" rows={5} value={form.instructions} onChange={set('instructions')} error={errors.instructions} />
        <div className="sm:col-span-2">
          {currentTask?.attachment && (
            <p className="mb-2 text-sm text-muted">
              Current PDF:{' '}
              <a href={apiUrl(`/admin/internship-tasks/${currentTask.id}/attachment`)} target="_blank" rel="noopener noreferrer" className="link">
                {currentTask.attachment.originalFileName} ({formatBytes(currentTask.attachment.sizeBytes)})
              </a>
            </p>
          )}
          <Input
            label="Task PDF"
            type="file"
            accept=".pdf,application/pdf"
            onChange={chooseAttachment}
            error={errors.attachment}
            hint="Optional brief or worksheet for participants (PDF, max 10 MB). A new upload replaces the current PDF."
          />
          {attachmentFile && <p className="mt-1 text-xs text-muted">Selected: {attachmentFile.name}</p>}
        </div>
        <details open={Boolean(currentTask)} className="rounded-xl border border-line p-4 sm:col-span-2">
          <summary className="cursor-pointer text-sm font-semibold">Optional task settings</summary>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Textarea label="Requirements (one per line)" rows={3} value={form.requirements} onChange={set('requirements')} />
            <Textarea label="Acceptance criteria (one per line)" rows={3} value={form.acceptanceCriteria} onChange={set('acceptanceCriteria')} />
            <Input label="Skills (comma-separated)" value={form.skills} onChange={set('skills')} />
            <Textarea label="Reference materials (Label | URL per line)" rows={2} value={form.resources} onChange={set('resources')} error={errors.resources} />
            <fieldset className="sm:col-span-2">
              <legend className="mb-2 text-[13px] font-medium">Accepted submission types</legend>
              <div className="flex flex-wrap gap-4">
                {TYPES.map(([v, l]) => (
                  <Checkbox key={v} label={l} checked={form.submissionTypes.includes(v)} onChange={(e) => setForm((f) => ({ ...f, submissionTypes: e.target.checked ? [...f.submissionTypes, v] : f.submissionTypes.filter((x) => x !== v) }))} />
                ))}
              </div>
            </fieldset>
            <Checkbox label="Required task" description="Required tasks count toward completion and the final score." checked={form.isRequired} onChange={set('isRequired')} />
            <Select label="Status" value={form.status} onChange={set('status')} options={[{ value: 'draft', label: 'Draft (hidden from participants)' }, { value: 'published', label: 'Published' }, ...(currentTask ? [{ value: 'archived', label: 'Archived' }] : [])]} />
          </div>
        </details>
        {released && (
          <Textarea label="Reason for change (required if you change the week, slot, marks or required status)" className="sm:col-span-2" rows={2} value={form.changeReason} onChange={set('changeReason')} hint="Released tasks: changes are audited and participants are notified of deadline changes." />
        )}
      </div>
    </Modal>
  );
}
