import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useApi } from '../../hooks/useApi.js';
import { useDocumentTitle } from '../../hooks/useCommon.js';
import { api, apiUrl } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import { Button, Card, EmptyState, ErrorState, Input, PageHeader, PageLoader, SectionHeader, Tabs } from '../../components/common/ui.jsx';
import { ConfirmDialog } from '../../components/common/Modal.jsx';
import { FileUpload } from '../../components/forms/FileUpload.jsx';

export default function AdminCourseOutlinesPage() {
  useDocumentTitle('Outlines');
  const toast = useToast();
  const { data: outlines, loading, error, reload } = useApi('/course-outlines');
  const [type, setType] = useState('course');
  const [title, setTitle] = useState('');
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const upload = async (event) => {
    event.preventDefault();
    if (!files[0] || !title.trim()) return;
    setUploading(true);
    try {
      const body = new FormData();
      body.append('title', title.trim());
      body.append('type', type);
      body.append('file', files[0]);
      await api.post('/admin/course-outlines', body);
      setTitle('');
      setFiles([]);
      await reload();
      toast.success(`${type === 'course' ? 'Course' : 'Internship'} outline uploaded.`);
    } catch (uploadError) {
      toast.error(uploadError.message);
    } finally {
      setUploading(false);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/admin/course-outlines/${deleteTarget.id}`);
      setDeleteTarget(null);
      await reload();
      toast.success('Course outline deleted.');
    } catch (deleteError) {
      toast.error(deleteError.message);
    } finally {
      setDeleting(false);
    }
  };

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !outlines) return <PageLoader />;

  return (
    <div className="space-y-6">
      <PageHeader title="Outlines" description="Manage separate outlines for courses and internships." />
      <Tabs
        className="mb-5"
        value={type}
        onChange={(value) => {
          setType(value);
          setTitle('');
          setFiles([]);
        }}
        tabs={[{ value: 'course', label: 'Course outlines' }, { value: 'internship', label: 'Internship outlines' }]}
      />
      <Card>
        <SectionHeader
          title={`Add a ${type} outline`}
          description={`Give the image a ${type} name so visitors can identify it.`}
        />
        <form onSubmit={upload} className="space-y-4">
          <Input
            label={type === 'course' ? 'Course or subject' : 'Internship or track'}
            placeholder={type === 'course' ? 'e.g. Web Development or Graphic Design' : 'e.g. Web Development Internship'}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={120}
            required
          />
          <FileUpload files={files} onChange={setFiles} allowedTypes={['png', 'jpg', 'webp']} maxSizeMB={10} maxFiles={1} disabled={uploading} />
          <Button type="submit" loading={uploading} disabled={!title.trim() || !files.length}>
            Upload outline
          </Button>
        </form>
      </Card>

      <section>
        <h2 className="mb-4 text-lg font-semibold">Published {type} outlines</h2>
        {outlines?.some((outline) => outline.type === type) ? (
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {outlines.filter((outline) => outline.type === type).map((outline) => (
              <Card key={outline.id} className="overflow-hidden p-0">
                <img
                  src={apiUrl(outline.imageUrl)}
                  alt={`${outline.title} ${type} outline`}
                  className="max-h-80 w-full bg-page object-contain"
                />
                <div className="flex items-center justify-between gap-3 p-4">
                  <h3 className="font-semibold">{outline.title}</h3>
                  <Button
                    variant="danger-outline"
                    size="sm"
                    icon={Trash2}
                    onClick={() => setDeleteTarget(outline)}
                    aria-label={`Delete ${outline.title} outline`}
                  >
                    Delete
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        ) : (
          <EmptyState title={`No ${type} outlines yet`} description="Upload an outline above to publish it on the website." />
        )}
      </section>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={remove}
        loading={deleting}
        title={`Delete this ${deleteTarget?.type || 'course'} outline?`}
        confirmLabel="Delete outline"
        tone="danger"
        message={`The ${deleteTarget?.title || 'selected'} outline will be removed from the website.`}
      />
    </div>
  );
}
