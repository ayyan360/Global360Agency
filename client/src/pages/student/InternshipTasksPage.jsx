import { ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useApi } from '../../hooks/useApi.js';
import { useDocumentTitle, useQueryState } from '../../hooks/useCommon.js';
import { Alert, Badge, ButtonLink, Card, ErrorState, PageLoader, StatusBadge } from '../../components/common/ui.jsx';
import { NoEnrollment } from '../../components/internship/NoEnrollment.jsx';
import { formatDate, formatDateTime } from '../../utils/format.js';

export default function InternshipTasksPage() {
  useDocumentTitle('Internship Tasks');
  const [q, setQ] = useQueryState({ week: 0 });
  const { data, loading, error, reload } = useApi('/student/internship/tasks', { params: q.week ? { week: q.week } : {}, keepPrevious: true });
  const { data: dash } = useApi(error?.status === 404 ? '/student/internship' : null);

  if (error?.status === 404) return <div><h1 className="mb-6 text-2xl font-bold">Internship Tasks</h1>{dash ? <NoEnrollment applications={dash.applications} onChanged={reload} /> : <PageLoader />}</div>;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <PageLoader />;

  const go = (week) => setQ({ week });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Internship Tasks</h1>
          <p className="mt-1 text-sm text-muted">Complete this week’s task slots. Tasks are released on staggered working days and are due at the end of the week. Times shown in {data.timezone}.</p>
        </div>
        <div className="flex items-center gap-2 rounded-xl border border-line bg-white p-1">
          <button type="button" onClick={() => go(data.week - 1)} disabled={data.week <= 1} className="grid size-9 place-items-center rounded-lg hover:bg-primary-light disabled:opacity-40" aria-label="Previous week"><ChevronLeft className="size-4" /></button>
          <span className="min-w-[170px] px-2 text-center text-sm font-semibold" aria-live="polite">
            Week {data.week} · {formatDate(data.days[0].date, { day: 'numeric', month: 'short' })} – {formatDate(data.days[6].date, { day: 'numeric', month: 'short' })}
          </span>
          <button type="button" onClick={() => go(data.week + 1)} disabled={data.week >= data.totalWeeks} className="grid size-9 place-items-center rounded-lg hover:bg-primary-light disabled:opacity-40" aria-label="Next week"><ChevronRight className="size-4" /></button>
        </div>
      </div>
      {data.program.submissionsLocked && (
        <Alert tone="warning" title="Submissions are locked">
          You can still view task instructions and submission history, but uploads and revisions are paused by the program administrator.
        </Alert>
      )}
      {data.week !== data.currentWeek && <button type="button" onClick={() => go(data.currentWeek)} className="text-sm font-medium text-primary hover:underline">Jump to current week ({data.currentWeek})</button>}

      <Card>
        <h2 className="text-lg font-semibold">Week {data.week} task slots</h2>
        {data.tasks.length ? (
          <ol className={`mt-4 space-y-3 ${loading ? 'opacity-60' : ''}`}>
            {data.tasks.map((t) => (
              <li key={t.id} className="flex flex-col gap-3 rounded-xl border border-line p-4 sm:flex-row sm:items-center">
                <span className="grid size-12 shrink-0 place-items-center rounded-lg bg-primary-light text-xs font-bold text-primary">Slot {t.slotNumber}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{t.isReleased ? <Link to={`/student/internship/tasks/${t.id}`} className="hover:text-primary">{t.title}</Link> : t.title}</p>
                  {t.description && <p className="mt-0.5 line-clamp-2 text-sm text-muted">{t.description}</p>}
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                    {t.skills?.slice(0, 3).map((s) => <Badge key={s}>{s}</Badge>)}
                    <span>Max {t.maxMarks} marks</span>
                    <span>Released {formatDateTime(t.availableAt, data.timezone)}</span>
                    {!t.isRequired && <Badge tone="outline">Optional</Badge>}
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
                  <StatusBadge status={t.status} />
                  <span className="text-xs text-muted">{t.isReleased ? `Due ${formatDateTime(t.dueAt, data.timezone)}` : `Available ${formatDateTime(t.availableAt, data.timezone)}`}</span>
                  {t.isReleased ? (
                    <ButtonLink to={`/student/internship/tasks/${t.id}`} size="sm" variant={!data.program.submissionsLocked && ['available', 'revision_required', 'overdue'].includes(t.status) ? 'primary' : 'outline'}>
                      {!data.program.submissionsLocked && ['available', 'overdue'].includes(t.status) ? 'Upload your work' : !data.program.submissionsLocked && t.status === 'revision_required' ? 'Submit revision' : 'View task'}
                    </ButtonLink>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs text-muted"><Lock className="size-3.5" /> Not released yet</span>
                  )}
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-4 text-sm text-muted">No tasks have been published for this week yet.</p>
        )}
      </Card>
    </div>
  );
}
