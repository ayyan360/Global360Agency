import { useState } from 'react';
import { BookOpen, Maximize2 } from 'lucide-react';
import { useApi } from '../../hooks/useApi.js';
import { useDocumentTitle } from '../../hooks/useCommon.js';
import { apiUrl } from '../../services/api.js';
import { EmptyState, ErrorState, PageLoader } from '../../components/common/ui.jsx';
import { Modal } from '../../components/common/Modal.jsx';

export default function CourseOutlinePage() {
  useDocumentTitle('Course Outlines');
  const { data, loading, error, reload } = useApi('/course-outlines');
  const [selectedOutline, setSelectedOutline] = useState(null);
  const [expanded, setExpanded] = useState(false);

  const openOutline = (outline) => {
    setSelectedOutline(outline);
    setExpanded(false);
  };
  const closeOutline = () => {
    setSelectedOutline(null);
    setExpanded(false);
  };

  if (loading && !data) return <PageLoader />;
  if (error) return <div className="container-page py-12"><ErrorState error={error} onRetry={reload} /></div>;
  if (!data?.length) {
    return (
      <div className="container-page py-12">
        <EmptyState icon={BookOpen} title="Course outline coming soon" description="Our course outline will be available here shortly." />
      </div>
    );
  }

  return (
    <>
      <section className="border-b border-line bg-primary-50/60">
        <div className="container-page py-10">
          <h1 className="text-3xl font-bold sm:text-4xl">Course Outlines</h1>
          <p className="mt-2 text-muted">Explore the topics covered across our courses.</p>
        </div>
      </section>
      <section className="container-page grid gap-5 py-8 sm:grid-cols-2 sm:py-12 xl:grid-cols-3">
        {data.map((outline) => (
          <button
            key={outline.id}
            type="button"
            onClick={() => openOutline(outline)}
            aria-label={`View ${outline.title} course outline`}
            aria-haspopup="dialog"
            className="group overflow-hidden rounded-[var(--radius-card)] border border-line bg-white text-left shadow-[var(--shadow-card)] transition hover:-translate-y-1 hover:border-primary/40 hover:shadow-[var(--shadow-pop)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <span className="relative block aspect-[4/3] overflow-hidden bg-page p-3">
              <img
                src={apiUrl(outline.imageUrl)}
                alt=""
                className="size-full object-contain transition-transform duration-200 group-hover:scale-[1.02]"
              />
              <span className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1.5 text-xs font-semibold text-primary shadow-sm">
                <Maximize2 className="size-3.5" aria-hidden="true" />
                Click to enlarge
              </span>
            </span>
            <span className="block border-t border-line px-5 py-4">
              <span className="block text-lg font-semibold text-ink">{outline.title}</span>
              <span className="mt-1 block text-sm text-muted">View course topics and details</span>
            </span>
          </button>
        ))}
      </section>
      <Modal
        open={Boolean(selectedOutline)}
        onClose={closeOutline}
        title={`${selectedOutline?.title || ''} Course Outline`}
        description={expanded ? 'Click the image to return to the preview.' : 'Click the image to view it larger.'}
        size={expanded ? 'xl' : 'md'}
      >
        {selectedOutline && (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-label={`${expanded ? 'Restore' : 'Maximize'} ${selectedOutline.title} course outline`}
            aria-expanded={expanded}
            className="block w-full rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <img
              src={apiUrl(selectedOutline.imageUrl)}
              alt={`${selectedOutline.title} course outline`}
              className={`mx-auto ${expanded ? 'max-h-[72vh]' : 'max-h-[48vh]'} w-full rounded-lg bg-page object-contain`}
            />
          </button>
        )}
      </Modal>
    </>
  );
}
