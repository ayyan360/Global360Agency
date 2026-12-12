import { useState } from 'react';
import { useApi } from '../../hooks/useApi.js';
import { useDocumentTitle, useQueryState } from '../../hooks/useCommon.js';
import { api, apiUrl } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import { Button, ButtonLink, PageHeader, StatusBadge } from '../../components/common/ui.jsx';
import { ConfirmDialog } from '../../components/common/Modal.jsx';
import { DataTable } from '../../components/common/DataTable.jsx';
import { FilterBar, FilterSelect } from '../../components/admin/AdminKit.jsx';
import { formatDate } from '../../utils/format.js';

export default function AdminPaymentsPage() {
  useDocumentTitle('Payment Approvals');
  const toast = useToast();
  const [query, setQuery] = useQueryState({ paymentStatus: 'pending', paymentType: '', paymentPurpose: '', paymentPage: 1 });
  const { data, meta, loading, error, reload } = useApi('/admin/certificate-payments', {
    params: {
      status: query.paymentStatus || undefined,
      certificateType: query.paymentType || undefined,
      paymentPurpose: query.paymentPurpose || undefined,
      page: query.paymentPage,
      pageSize: 15,
    },
  });
  const [rejecting, setRejecting] = useState(null);
  const [busy, setBusy] = useState(false);

  const reviewPayment = async (item, decision, note) => {
    setBusy(true);
    try {
      await api.post(`/admin/certificate-payments/${item.id}/review`, { decision, ...(note ? { note } : {}) });
      toast.success(decision === 'approve'
        ? item.paymentPurpose === 'course_enrollment'
          ? 'Course payment approved. The learner can now access the course.'
          : item.paymentPurpose === 'subscription'
            ? 'Subscription payment approved. The learner now has six months of access.'
            : item.paymentPurpose === 'internship_access'
              ? 'Internship pass approved. The learner can now apply.'
              : 'Payment approved. The certificate is now available to the learner.'
        : 'Payment rejected. The learner can submit a corrected receipt.');
      setRejecting(null);
      reload();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Payment Approvals"
        description="Review receipts for course access, subscriptions, internship passes and certificates. Access is granted only after approval."
      />
      <FilterBar>
        <FilterSelect
          label="Payment status"
          value={query.paymentStatus}
          onChange={(paymentStatus) => setQuery({ paymentStatus, paymentPage: 1 })}
          options={[{ value: 'pending', label: 'Pending review' }, { value: 'approved', label: 'Approved' }, { value: 'rejected', label: 'Rejected' }, { value: '', label: 'All statuses' }]}
        />
        <FilterSelect
          label="Payment type"
          value={query.paymentType}
          onChange={(paymentType) => setQuery({ paymentType, paymentPage: 1 })}
          options={[{ value: 'course', label: 'Course' }, { value: 'internship', label: 'Internship' }, { value: '', label: 'All types' }]}
        />
        <FilterSelect
          label="Payment purpose"
          value={query.paymentPurpose}
          onChange={(paymentPurpose) => setQuery({ paymentPurpose, paymentPage: 1 })}
          options={[{ value: 'course_enrollment', label: 'Course access' }, { value: 'subscription', label: 'Subscription' }, { value: 'internship_access', label: 'Internship pass' }, { value: 'certificate', label: 'Certificate' }, { value: '', label: 'All purposes' }]}
        />
      </FilterBar>
      <DataTable
        caption="Course, subscription, internship and certificate payment receipts"
        loading={loading}
        error={error}
        onRetry={reload}
        rows={data}
        meta={meta}
        onPage={(paymentPage) => setQuery({ paymentPage }, { resetPage: false })}
        columns={[
          { key: 'learner', header: 'Learner', render: (p) => <div><p className="font-semibold">{p.user.name}</p><p className="text-xs text-muted">{p.user.email}</p></div> },
          { key: 'certificate', header: 'Item', render: (p) => <div><p className="font-medium">{p.certificate.title}</p><p className="text-xs text-muted">{p.paymentPurpose === 'course_enrollment' ? 'Course access' : p.paymentPurpose === 'subscription' ? 'Six-month subscription' : p.paymentPurpose === 'internship_access' ? 'Standalone internship pass' : `${p.certificateType} certificate`} · PKR {Number(p.certificate.fee).toLocaleString()}</p>{p.certificate.number && <p className="font-mono text-[11px] text-muted">{p.certificate.number}</p>}</div> },
          { key: 'submittedAt', header: 'Receipt', render: (p) => <a href={apiUrl(`/admin/certificate-payments/${p.id}/receipt`)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${p.user.name}'s private payment receipt`}><img src={apiUrl(`/admin/certificate-payments/${p.id}/receipt`)} crossOrigin="use-credentials" alt="Payment receipt" className="h-16 w-24 rounded-lg border border-line bg-page object-contain" /></a> },
          { key: 'status', header: 'Status', render: (p) => <div><StatusBadge status={p.status} />{p.reviewNote && <p className="mt-1 max-w-48 text-xs text-muted">{p.reviewNote}</p>}</div> },
          { key: 'actions', header: 'Actions', render: (p) => p.applicationReviewUrl ? <ButtonLink to={p.applicationReviewUrl} size="sm" variant="outline">Review application</ButtonLink> : p.status === 'pending' ? <div className="flex gap-2"><Button size="sm" onClick={() => reviewPayment(p, 'approve')}>Approve</Button><Button size="sm" variant="outline" onClick={() => setRejecting(p)}>Reject</Button></div> : <span className="text-xs text-muted">{p.reviewedAt ? formatDate(p.reviewedAt) : '—'}</span> },
        ]}
      />
      <ConfirmDialog
        open={Boolean(rejecting)}
        onClose={() => setRejecting(null)}
        onConfirm={(note) => reviewPayment(rejecting, 'reject', note)}
        loading={busy}
        requireReason
        reasonLabel="Reason for rejection"
        title="Reject this payment receipt?"
        confirmLabel="Reject receipt"
        message={rejecting && `${rejecting.user.name} will be notified and can upload a corrected receipt.`}
      />
    </div>
  );
}
