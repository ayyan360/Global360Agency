import { useState } from 'react';
import { Award, Copy, Download, ExternalLink } from 'lucide-react';
import { useApi } from '../../hooks/useApi.js';
import { useDocumentTitle } from '../../hooks/useCommon.js';
import { api, downloadFile } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import { Alert, Button, ButtonLink, Card, CardSkeleton, EmptyState, ErrorState, KeyValue, PageHeader, PageLoader, ProgressBar, StatusBadge, Tabs } from '../../components/common/ui.jsx';
import { CertificatePreview, EligibilityChecklist, ScoringExplanation } from '../../components/internship/Results.jsx';
import { CertificatePaymentPanel } from '../../components/student/CertificatePaymentPanel.jsx';
import { CertificateIllustration } from '../../components/common/Illustrations.jsx';
import { formatDate, pct } from '../../utils/format.js';

export default function InternshipCertificatePage() {
  useDocumentTitle('Certificates');
  const [tab, setTab] = useState('internship');
  const courses = useApi('/student/courses');
  const internship = useApi('/student/internship/certificate');
  const { data: courseData, loading: coursesLoading, error: coursesError, reload: reloadCourses } = courses;
  const { data: internshipData, loading: internshipLoading, error: internshipError, reload: reloadInternship } = internship;

  return (
    <div className="space-y-6">
      <PageHeader title="Certificates" description="View and download your course and internship certificates." />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'internship', label: 'Internship certificate' },
          { value: 'course', label: 'Course certificates' },
        ]}
      />
      {tab === 'course'
        ? <CourseCertificates courses={courseData} loading={coursesLoading} error={coursesError} reload={reloadCourses} />
        : <InternshipCertificate data={internshipData} loading={internshipLoading} error={internshipError} reload={reloadInternship} />}
    </div>
  );
}

function CourseCertificates({ courses, loading, error, reload }) {
  const toast = useToast();
  const [downloading, setDownloading] = useState(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !courses) return <CardSkeleton count={2} />;
  if (!courses?.length) {
    return <EmptyState icon={Award} title="Not participated" description="You are not enrolled in any courses yet." action={<ButtonLink to="/courses">Browse courses</ButtonLink>} />;
  }

  const download = async (item) => {
    setDownloading(item.course.id);
    try {
      await downloadFile(
        `/student/courses/${item.course.id}/certificate/download`,
        `Course Completion - ${item.course.title} - Global 360 Official (Private) Limited.pdf`
      );
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDownloading(null);
    }
  };

  return (
    <div className="space-y-5">
      {courses.map((item) => {
        const isLiveCourse = item.learningMode === 'live';
        const complete = isLiveCourse
          ? item.status === 'completed'
          : item.totalLessons > 0 && item.completedLessons === item.totalLessons;
        const eligible = Boolean(item.course.curriculumLocked && complete && item.certificate);
        const certificate = item.certificate;
        return (
          <Card key={item.enrollmentId}>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold">{item.course.title}</h2>
                <p className="mt-1 text-sm text-muted">
                  {isLiveCourse
                    ? (complete ? 'Live course completed by your teaching team' : 'Live course completion is confirmed by your teaching team')
                    : `${item.completedLessons} of ${item.totalLessons} lessons completed`}
                  {item.course.curriculumLocked ? ' · Curriculum locked' : ' · Curriculum still open'}
                </p>
              </div>
              {isLiveCourse
                ? <StatusBadge status={item.status} />
                : <span className="text-sm font-semibold">{item.progress}%</span>}
            </div>
            {!isLiveCourse && <ProgressBar value={item.progress} label={`${item.course.title} completion`} className="mt-3" />}
            {eligible ? (
              <div className="mt-5 space-y-4">
                {item.certificatePayment?.required && item.certificatePayment.status !== 'approved' ? (
                  <CertificatePaymentPanel certificateType="course" certificateId={certificate.id} payment={item.certificatePayment} onSubmitted={reload} />
                ) : null}
                <Card>
                  <h3 className="font-semibold">Certificate details</h3>
                  <dl className="mt-4 grid gap-3 sm:grid-cols-2">
                    <KeyValue label="Certificate name">{certificate.recipientName}</KeyValue>
                    <KeyValue label="Course">{item.course.title}</KeyValue>
                    <KeyValue label="Completion date">{formatDate(certificate.completionDate)}</KeyValue>
                    <KeyValue label="Issued">{formatDate(certificate.issuedAt)}</KeyValue>
                    <KeyValue label="Certificate number"><span className="font-mono">{certificate.certificateNumber}</span></KeyValue>
                  </dl>
                </Card>
                {!item.certificatePayment?.required || item.certificatePayment.status === 'approved' ? (
                  <>
                    <CertificatePreview
                      certificate={certificate}
                      description={`has successfully completed the course ${item.course.title}, in recognition of their dedication, hard work and valuable contribution to Global 360 Official (Private) Limited.`}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-sm text-muted">Certificate {certificate.certificateNumber}</p>
                      <div className="flex flex-wrap gap-2">
                        <a href={`/verify-certificate/${encodeURIComponent(certificate.certificateNumber)}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center gap-2 rounded-[10px] border border-line bg-white px-4 text-sm font-semibold hover:bg-primary-50"><ExternalLink className="size-4" /> Verify certificate</a>
                        <Button icon={Download} onClick={() => download(item)} loading={downloading === item.course.id}>Download Certificate (PDF)</Button>
                      </div>
                    </div>
                  </>
                ) : null}
              </div>
            ) : (
              <p className="mt-4 text-sm text-muted">
                {isLiveCourse
                  ? complete
                    ? 'Your live course is complete. Its course certificate will appear here after it has been issued; your internship voucher is available in My Courses.'
                    : 'Your teaching team will mark the live course complete after you finish the scheduled classes. Any issued course certificate will appear here.'
                  : complete
                  ? 'You have completed every lesson. Your certificate will be issued automatically once the course curriculum is locked.'
                  : 'Complete every lesson. Your certificate will be issued automatically after you finish and the course curriculum is locked.'}
              </p>
            )}
          </Card>
        );
      })}
    </div>
  );
}

function InternshipCertificate({ data, loading, error, reload }) {
  const toast = useToast();
  const [downloading, setDownloading] = useState(null);
  const [voucherCode, setVoucherCode] = useState('');
  const [voucherError, setVoucherError] = useState('');
  const [redeemingVoucher, setRedeemingVoucher] = useState(false);
  if (error?.status === 404) {
    return <EmptyState icon={Award} title="Not participated" description="You are not enrolled in an internship program." action={<ButtonLink to="/student/internship">Explore internship</ButtonLink>} />;
  }
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <PageLoader />;
  const { certificate: c, results: r, enrollment } = data;
  const verifyUrl = c ? `${window.location.origin}${c.verificationPath}` : null;
  const previousCertificates = (data.certificates || []).filter((certificate) => certificate.id !== c?.id);

  const download = async (certificate = c) => {
    const enrollmentId = certificate?.enrollmentId || enrollment.id;
    setDownloading(enrollmentId);
    try {
      await downloadFile(
        `/student/internship/certificates/${enrollmentId}/download`,
        `Internship Completion - ${certificate.programTitle} - Global 360 Official (Private) Limited.pdf`
      );
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDownloading(null);
    }
  };
  const redeemVoucher = async (event) => {
    event.preventDefault();
    setVoucherError('');
    setRedeemingVoucher(true);
    try {
      await api.post('/student/internship/certificate/voucher', { code: voucherCode });
      setVoucherCode('');
      toast.success('Voucher applied. Your internship certificate is available at no extra charge.');
      await reload();
    } catch (requestError) {
      setVoucherError(requestError.message);
    } finally {
      setRedeemingVoucher(false);
    }
  };

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted">Internship program: <span className="font-medium text-ink">{enrollment.program.title}</span></p>
      {previousCertificates.length > 0 && (
        <Card>
          <h2 className="text-lg font-semibold">Other internship certificates</h2>
          <ul className="mt-4 divide-y divide-line">
            {previousCertificates.map((certificate) => {
              const canDownload = certificate.status === 'valid' &&
                (!certificate.certificatePayment?.required || certificate.certificatePayment.status === 'approved');
              return (
                <li key={certificate.id} className="py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="font-semibold">{certificate.programTitle}</h3>
                      <p className="mt-1 text-sm text-muted">
                        {certificate.track} · Issued {formatDate(certificate.issuedAt)} · <span className="font-mono">{certificate.certificateNumber}</span>
                      </p>
                    </div>
                    <StatusBadge status={certificate.status} />
                  </div>
                  {certificate.status === 'valid' && certificate.certificatePayment?.required && certificate.certificatePayment.status !== 'approved' && (
                    <CertificatePaymentPanel
                      certificateType="internship"
                      certificateId={certificate.id}
                      payment={certificate.certificatePayment}
                      onSubmitted={reload}
                    />
                  )}
                  {canDownload && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        icon={Download}
                        size="sm"
                        onClick={() => download(certificate)}
                        loading={downloading === certificate.enrollmentId}
                      >
                        Download Certificate (PDF)
                      </Button>
                      <a href={certificate.verificationPath} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center gap-2 rounded-[10px] border border-line bg-white px-3 text-sm font-semibold hover:bg-primary-50">
                        <ExternalLink className="size-4" /> Verify
                      </a>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      {c && c.status === 'valid' ? (
        <div className="grid gap-6 xl:grid-cols-[1fr_320px]">
          <div className="space-y-4">
            {c.feeWaived && <Alert tone="success">Your certificate fee was included because this certificate was issued during an active subscription.</Alert>}
            {data.certificatePayment?.required && data.certificatePayment.status !== 'approved' ? (
              <>
                {!data.voucherApplied && data.availableVouchers?.length > 0 && (
                  <Card className="border-success/30 bg-success-light/30">
                    <h2 className="font-semibold">Have a live-course voucher?</h2>
                    <p className="mt-1 text-sm text-muted">A one-time voucher from a completed, paid live course can cover this internship certificate fee. You can also find your code in My Courses.</p>
                    <form onSubmit={redeemVoucher} className="mt-4 flex flex-wrap items-end gap-3">
                      <label className="min-w-60 flex-1 text-sm font-medium">
                        Voucher code
                        <input value={voucherCode} onChange={(event) => setVoucherCode(event.target.value)} required maxLength={32} placeholder="Paste your course-completion voucher" className="mt-1.5 h-11 w-full rounded-[10px] border border-line bg-white px-3 font-mono text-sm focus:border-primary focus:outline-none focus:ring-3 focus:ring-primary/15" />
                      </label>
                      <Button type="submit" loading={redeemingVoucher}>Apply voucher</Button>
                    </form>
                    {voucherError && <p role="alert" className="mt-2 text-sm text-danger">{voucherError}</p>}
                    <ul className="mt-3 space-y-1 text-xs text-muted">
                      {data.availableVouchers.map((voucher) => <li key={voucher.code}>{voucher.courseTitle}: <code className="font-mono font-semibold text-ink">{voucher.code}</code></li>)}
                    </ul>
                  </Card>
                )}
                <CertificatePaymentPanel certificateType="internship" certificateId={c.id} payment={data.certificatePayment} onSubmitted={reload} />
              </>
            ) : (
              <>
                <CertificatePreview certificate={c} />
                <div className="flex flex-wrap justify-center gap-3">
                  <Button icon={Download} size="lg" onClick={() => download(c)} loading={downloading === c.enrollmentId}>Download Certificate (PDF)</Button>
                  <a href={c.verificationPath} target="_blank" rel="noopener noreferrer" className="inline-flex h-12 items-center gap-2 rounded-xl border border-line bg-white px-5 text-sm font-semibold hover:bg-primary-50"><ExternalLink className="size-4" /> Public verification page</a>
                </div>
              </>
            )}
          </div>
          <Card className="h-fit">
            <h2 className="font-semibold">Certificate details</h2>
            <dl className="mt-4 space-y-3">
              <KeyValue label="Status"><StatusBadge status="valid" /></KeyValue>
              <KeyValue label="Certificate name">{c.recipientName}</KeyValue>
              <KeyValue label="Certificate number"><span className="font-mono">{c.certificateNumber}</span></KeyValue>
              <KeyValue label="Final score">{pct(c.finalScore, 2)}</KeyValue>
              <KeyValue label="Completion date">{formatDate(c.completionDate)}</KeyValue>
              <KeyValue label="Issued">{formatDate(c.issuedAt)}</KeyValue>
            </dl>
            <div className="mt-5 rounded-lg bg-primary-50 p-3">
              <p className="text-xs text-muted">Verification link</p>
              <div className="mt-1 flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate text-xs">{verifyUrl}</code>
                <button type="button" onClick={() => navigator.clipboard?.writeText(verifyUrl).then(() => toast.success('Link copied.'))} className="rounded p-1 text-primary hover:bg-primary-light" aria-label="Copy verification link"><Copy className="size-4" /></button>
              </div>
            </div>
          </Card>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
          <Card>
            <div className="flex items-center gap-4">
              <CertificateIllustration className="w-28 shrink-0" />
              <div>
                <p className="text-lg font-semibold">
                  {c?.status === 'revoked' ? 'Certificate revoked' : r.outcome === 'not_qualified' ? 'Completed — Not Qualified' : r.outcome === 'awaiting_assessments' ? 'Awaiting final assessments' : 'Not yet eligible'}
                </p>
                <p className="mt-1 text-sm text-muted">
                  {c?.status === 'revoked'
                    ? 'This certificate was revoked and is no longer valid. Contact support for details.'
                    : r.outcome === 'not_qualified'
                      ? `Your final score was ${pct(r.finalScore, 2)}. A certificate requires meeting every requirement below, including a final score of at least ${r.threshold}%.`
                      : r.outcome === 'awaiting_assessments'
                        ? 'The program has ended. Your certificate status will be decided once all required submissions are assessed.'
                        : `Your certificate becomes available after the program ends on ${formatDate(enrollment.endDate)}, if you meet all requirements.`}
                </p>
              </div>
            </div>
            <div className="mt-6 border-t border-line pt-5"><EligibilityChecklist checks={r.checks} /></div>
          </Card>
          <div className="space-y-4">
            <Card>
              <h2 className="flex items-center gap-2 font-semibold"><Award className="size-5 text-primary" /> Your results so far</h2>
              <dl className="mt-4 grid grid-cols-2 gap-4">
                <KeyValue label="Task completion">{pct(r.completionProgress, 1)}</KeyValue>
                <KeyValue label={r.scoreIsFinal ? 'Final score' : 'Provisional score'}>{pct(r.scoreIsFinal ? r.finalScore : r.provisionalScore, 1)}</KeyValue>
                <KeyValue label="Certificate threshold">{r.threshold}%</KeyValue>
                <KeyValue label="Eligibility"><StatusBadge status={r.outcome} /></KeyValue>
              </dl>
            </Card>
            <ScoringExplanation results={r} />
            <Alert tone="info">Internship certificates are issued automatically once all completion and score requirements pass. <a href="/student/internship/progress" className="link">View detailed progress</a></Alert>
          </div>
        </div>
      )}
    </div>
  );
}
