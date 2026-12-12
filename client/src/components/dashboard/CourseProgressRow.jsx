import { Link } from 'react-router-dom';
import { CalendarClock, Download, ExternalLink } from 'lucide-react';
import { CourseThumbnail } from '../courses/CourseThumbnail.jsx';
import { Button, ButtonLink, ProgressBar, StatusBadge } from '../common/ui.jsx';
import { Alert } from '../common/ui.jsx';
import { CertificatePaymentPanel } from '../student/CertificatePaymentPanel.jsx';
import { formatDate, formatDateTime } from '../../utils/format.js';

export function CourseProgressRow({ item, showMeta = false, onDownloadCertificate, downloadingCertificate = false, onRefresh }) {
  const done = item.status === 'completed' || item.progress === 100;
  return (
    <li className="flex flex-col gap-4 py-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <Link to={`/courses/${item.course.slug}`} className="w-full shrink-0 sm:w-28">
          <CourseThumbnail src={item.course.thumbnailUrl} lessonThumbnailUrl={item.course.lessonThumbnailUrl} title={item.course.title} category={item.course.category} rounded="rounded-lg" />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link to={`/courses/${item.course.slug}`} className="font-semibold text-ink hover:text-primary">{item.course.title}</Link>
            {done && <StatusBadge status="completed" />}
          </div>
          {showMeta && <p className="mt-0.5 text-xs text-muted">Enrolled {formatDate(item.enrolledAt)} · {item.learningMode === 'live' ? 'Live tutor lessons' : `${item.completedLessons} of ${item.totalLessons} lessons completed`}</p>}
          {item.learningMode === 'live' ? (
            <p className="mt-2 text-xs text-muted">
              {item.status === 'completed'
                ? `Completed by your teaching team${item.completedAt ? ` on ${formatDate(item.completedAt)}` : ''}. Your internship voucher is below.`
                : 'Your teaching team will mark the course complete after your scheduled classes. We’ll notify you when your voucher is ready.'}
            </p>
          ) : (
            <div className="mt-2 flex items-center gap-3">
              <ProgressBar value={item.progress} label={`${item.course.title} progress`} className="max-w-md" />
              <span className="w-10 text-right text-xs font-semibold text-ink">{item.progress}%</span>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
          {item.paymentStatus === 'pending' && !item.accessActive ? (
            <StatusBadge status="pending" />
          ) : !item.accessActive ? (
            <ButtonLink to="/student/subscription" size="sm" variant="outline">Restore access</ButtonLink>
          ) : item.learningMode === 'live' ? (
            <StatusBadge status={item.status} />
          ) : item.continueLessonId ? (
            <ButtonLink to={`/learn/${item.course.slug}/${item.continueLessonId}`} size="sm" variant={done ? 'outline' : 'primary'}>
              {done ? 'Review course' : item.progress > 0 ? 'Continue Learning' : 'Start Learning'}
            </ButtonLink>
          ) : (
            <span className="text-xs text-muted">No lessons yet</span>
          )}
          {item.learningMode !== 'live' && item.course.curriculumLocked && item.progress === 100 && item.certificate && onDownloadCertificate && (
            item.certificatePayment?.required && item.certificatePayment.status !== 'approved' ? (
              <ButtonLink to="/student/certificates" size="sm" variant="outline">Complete certificate payment</ButtonLink>
            ) : (
              <Button icon={Download} size="sm" variant="outline" onClick={() => onDownloadCertificate(item.course.id, item.course.title)} loading={downloadingCertificate}>
                Certificate PDF
              </Button>
            )
          )}
        </div>
      </div>
      {item.learningMode === 'live' && item.batchStartDate && (
        <div className="rounded-xl border border-primary-200 bg-primary-50 p-3 text-sm text-primary">
          <span className="font-semibold">Live batch starts:</span> {formatDate(item.batchStartDate)}
        </div>
      )}
      {item.paymentStatus === 'pending' && !item.accessActive && (
        <div className="w-full">
          <CertificatePaymentPanel
            certificateType="course"
            certificateId={item.enrollmentId}
            payment={item.liveCoursePayment}
            onSubmitted={onRefresh}
            receiptEndpoint={`/student/course-enrollments/${item.enrollmentId}/payment-receipt`}
            heading="Complete your course access payment"
            paymentLabel="course fee"
          />
        </div>
      )}
      {item.learningMode === 'live' && item.accessActive && (
        <div className="w-full space-y-3">
          <div className="rounded-xl border border-line p-4">
              <h3 className="flex items-center gap-2 font-semibold"><CalendarClock className="size-4 text-primary" /> Your live class schedule</h3>
              {item.liveSessions?.length ? (
                <ul className="mt-3 divide-y divide-line">
                  {item.liveSessions.map((session) => (
                    <li key={session.id} className="flex flex-wrap items-center gap-3 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">{session.title}</p>
                        <p className="text-xs text-muted">{formatDateTime(session.startsAt)} · {session.durationMinutes} minutes (your local time)</p>
                      </div>
                      <a href={session.meetingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-white hover:bg-primary-600">Join class <ExternalLink className="size-3.5" /></a>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-2 text-sm text-muted">Your access is active. The teaching team is preparing your schedule; it will appear here as soon as classes are set.</p>}
          </div>
          {item.completionVoucher && (
            <Alert tone="success" title="Your one-time internship certificate voucher">
              <p>Save this code. After you qualify for an internship certificate, enter it on the Certificates page instead of paying the internship certificate fee.</p>
              <code className="mt-2 inline-block rounded bg-white px-2 py-1 font-mono font-bold text-ink">{item.completionVoucher.code}</code>
              {item.completionVoucher.redeemedAt && <span className="ml-2 text-xs">Already redeemed</span>}
            </Alert>
          )}
        </div>
      )}
      {!item.accessActive && item.paymentStatus !== 'pending' && (
        <Alert tone="warning">Your subscription access has ended. Renew a qualifying plan or purchase standalone access to continue; your progress is saved.</Alert>
      )}
    </li>
  );
}
