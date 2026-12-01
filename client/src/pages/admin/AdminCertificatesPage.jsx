import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, ExternalLink, ShieldX } from 'lucide-react';
import { useApi } from '../../hooks/useApi.js';
import { useDocumentTitle, useQueryState } from '../../hooks/useCommon.js';
import { api, downloadFile } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import { PageHeader, StatusBadge } from '../../components/common/ui.jsx';
import { ConfirmDialog } from '../../components/common/Modal.jsx';
import { DataTable } from '../../components/common/DataTable.jsx';
import { FilterBar, FilterSelect, SearchInput } from '../../components/admin/AdminKit.jsx';
import { formatDate } from '../../utils/format.js';

export default function AdminCertificatesPage() {
  useDocumentTitle('Certificates');
  const toast = useToast();
  const [q, setQ] = useQueryState({ search: '', status: '', page: 1 });
  const { data, meta, loading, error, reload } = useApi('/admin/internship-certificates', { params: { search: q.search || undefined, status: q.status || undefined, page: q.page, pageSize: 15 } });
  const [revoking, setRevoking] = useState(null);
  const [busy, setBusy] = useState(false);

  const revoke = async (reason) => {
    setBusy(true);
    try {
      await api.post(`/admin/internship-certificates/${revoking.id}/revoke`, { reason });
      toast.success('Certificate revoked. Public verification now reports it as revoked.');
      setRevoking(null);
      reload();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Certificates" description="Certificates are issued automatically when a participant qualifies. Revocation is audited and reflected on the public verification page." />
      <FilterBar>
        <SearchInput value={q.search} onChange={(search) => setQ({ search })} placeholder="Search holder name or certificate ID" />
        <FilterSelect label="Status" value={q.status} onChange={(status) => setQ({ status })} options={[{ value: 'valid', label: 'Valid' }, { value: 'revoked', label: 'Revoked' }]} />
      </FilterBar>
      <DataTable
        caption="Certificates"
        loading={loading}
        error={error}
        onRetry={reload}
        rows={data}
        meta={meta}
        onPage={(page) => setQ({ page }, { resetPage: false })}
        columns={[
          { key: 'certificateNumber', header: 'Certificate ID', render: (c) => <span className="font-mono text-xs">{c.certificateNumber}</span> },
          { key: 'recipientName', header: 'Holder', render: (c) => <div><Link to={`/admin/internship-participants/${c.enrollmentId}`} className="font-semibold hover:text-primary">{c.recipientName}</Link><p className="text-xs text-muted">{c.enrollment?.participant?.email}</p></div> },
          { key: 'programTitle', header: 'Program', render: (c) => <span>{c.programTitle}<br /><span className="text-xs text-muted">{c.track}</span></span> },
          { key: 'finalScore', header: 'Score', render: (c) => `${Number(c.finalScore).toFixed(2)}%` },
          { key: 'issuedAt', header: 'Issued', render: (c) => formatDate(c.issuedAt) },
          { key: 'status', header: 'Status', render: (c) => <StatusBadge status={c.status} /> },
          {
            key: 'actions',
            header: 'Actions',
            render: (c) => (
              <div className="flex justify-end gap-1">
                <a href={`/verify-certificate/${c.certificateNumber}`} target="_blank" rel="noopener noreferrer" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-primary-light hover:text-primary" aria-label="Open verification page" title="Verification page"><ExternalLink className="size-4" /></a>
                <button type="button" onClick={() => downloadFile(`/admin/internship-certificates/${c.id}/download`, `${c.certificateNumber}.pdf`).catch((e) => toast.error(e.message))} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-primary-light hover:text-primary" aria-label="Download PDF" title="Download PDF"><Download className="size-4" /></button>
                {c.status === 'valid' && <button type="button" onClick={() => setRevoking(c)} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-danger-light hover:text-danger" aria-label="Revoke certificate" title="Revoke"><ShieldX className="size-4" /></button>}
              </div>
            ),
          },
        ]}
      />
      <ConfirmDialog open={Boolean(revoking)} onClose={() => setRevoking(null)} onConfirm={revoke} loading={busy} requireReason reasonLabel="Revocation reason" title="Revoke certificate?" confirmLabel="Revoke certificate" message={revoking && `Certificate ${revoking.certificateNumber} for ${revoking.recipientName} will be marked as revoked. This cannot be undone and the holder will be notified.`} />
    </div>
  );
}
