import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Mock the API layer so page tests run without a server.
const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() }));
vi.mock('../services/api.js', async () => {
  const actual = await vi.importActual('../services/api.js');
  return { ...actual, api: apiMock, ensureCsrf: vi.fn(async () => 'token'), setCsrfToken: vi.fn() };
});

import { AuthProvider } from '../context/AuthContext.jsx';
import { ToastProvider } from '../context/ToastContext.jsx';
import { RequireAuth } from '../routes/guards.jsx';
import { NotificationBell } from '../components/layout/NotificationBell.jsx';
import LoginPage from '../pages/auth/LoginPage.jsx';
import CourseDetailPage from '../pages/public/CourseDetailPage.jsx';
import CourseOutlinePage from '../pages/public/CourseOutlinePage.jsx';
import InternshipDetailPage from '../pages/internship/InternshipDetailPage.jsx';
import InternshipTaskDetailPage from '../pages/student/InternshipTaskDetailPage.jsx';
import InternshipCertificatePage from '../pages/student/InternshipCertificatePage.jsx';
import InternshipApplyPage from '../pages/internship/InternshipApplyPage.jsx';
import VerifyCertificatePage from '../pages/public/VerifyCertificatePage.jsx';
import { ApiError } from '../services/api.js';

function renderWithProviders(ui, { route = '/' } = {}) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <ToastProvider>
        <AuthProvider>{ui}</AuthProvider>
      </ToastProvider>
    </MemoryRouter>
  );
}

function mockCourseDetail({
  videoSubscriptionAccess = false,
  liveSubscriptionAccess = false,
  videoCourseFee = 2000,
  liveCourseFee = 3000,
  certificateFee = 1000,
  hasVideoLessons = true,
  nextLiveBatchSessions = [],
} = {}) {
  apiMock.get.mockImplementation(async (url) => {
    if (url === '/auth/me') return { data: { data: { user: null } } };
    if (url === '/courses/course-one') {
      return {
        data: {
          data: {
            id: 'course-id',
            slug: 'course-one',
            title: 'Course One',
            shortDescription: 'A practical course',
            description: 'Course description',
            category: 'Web Development',
            level: 'beginner',
            language: 'English',
            lessonCount: 1,
            durationSeconds: 600,
            rating: null,
            reviewCount: 0,
            videoCourseFee,
            liveCourseFee,
            certificateFee,
            nextLiveBatchStartDate: '2026-12-16',
            nextLiveBatchSessions,
            hasVideoLessons,
            isSample: false,
            modules: [{
              id: 'module-id',
              title: 'Module One',
              lessons: [{ id: 'lesson-id', title: 'Lesson One', durationSeconds: 600, isPreview: false, isCompleted: false }],
            }],
            reviews: [],
            related: [],
            viewer: {
              isEnrolled: false,
              enrollment: null,
              videoSubscriptionAccess,
              liveSubscriptionAccess,
              completedLessons: 0,
              totalLessons: 1,
              progress: 0,
              nextLessonId: 'lesson-id',
              inWishlist: false,
              canManage: false,
            },
          },
        },
      };
    }
    throw new Error(`unexpected GET ${url}`);
  });
}

beforeEach(() => {
  Object.values(apiMock).forEach((fn) => fn.mockReset());
  apiMock.get.mockImplementation(async (url) => {
    if (url === '/auth/me') return { data: { data: { user: null } } };
    throw new Error(`unexpected GET ${url}`);
  });
});

describe('Pages', () => {
  it('shows the program-specific internship duration instead of a fixed three months', async () => {
    apiMock.get.mockImplementation(async (url) => {
      if (url === '/auth/me') return { data: { data: { user: null } } };
      if (url === '/internships/program-one') {
        return {
          data: {
            data: {
              id: 'program-id',
              slug: 'program-one',
              title: 'Program One',
              track: 'Web Development',
              shortDescription: 'A practical internship',
              description: 'Program details.',
              durationMonths: 1.5,
              durationLabel: '45 days (about 1.5 months)',
              workingDays: [1, 2, 3, 4, 5],
              applicationWindow: { isOpen: true },
              viewer: null,
              accessFee: 0,
              certificateFee: 0,
              certificateThreshold: 70,
              completionRules: { minCompletionPercent: 80 },
              objectives: [],
              skills: [],
              weeklyCurriculum: [],
              eligibility: [],
              timezone: 'Asia/Karachi',
            },
          },
        };
      }
      throw new Error(`unexpected GET ${url}`);
    });

    renderWithProviders(
      <Routes>
        <Route path="/internship/:slug" element={<InternshipDetailPage />} />
      </Routes>,
      { route: '/internship/program-one' }
    );

    expect(await screen.findByText('45 days (about 1.5 months) · starts on enrollment')).toBeVisible();
    expect(screen.getByText('45 days (about 1.5 months) from enrollment')).toBeVisible();
    expect(screen.queryByText('3 months from enrollment')).not.toBeInTheDocument();
  });

  it('lets a student apply while an internship pass receipt is pending', async () => {
    apiMock.get.mockImplementation(async (url) => {
      if (url === '/auth/me') {
        return { data: { data: { user: { id: 'student-id', name: 'Student One', email: 'student@example.com', role: 'student' } } } };
      }
      if (url === '/internships/program-one') {
        return {
          data: {
            data: {
              id: 'program-id',
              title: 'Program One',
              track: 'Web Development',
              certificateThreshold: 70,
              certificateFee: 0,
              applicationWindow: { isOpen: true },
              viewer: {
                enrollment: null,
                application: null,
                access: {
                  entitled: false,
                  payment: { required: true, status: 'pending', amount: 2200, currency: 'PKR' },
                },
              },
            },
          },
        };
      }
      throw new Error(`unexpected GET ${url}`);
    });
    apiMock.post.mockResolvedValue({ data: { data: { status: 'pending' } } });

    renderWithProviders(
      <Routes>
        <Route path="/internship/apply/:slug" element={<InternshipApplyPage />} />
      </Routes>,
      { route: '/internship/apply/program-one' }
    );

    expect(await screen.findByText(/admin will review the application and receipt together/i)).toBeVisible();
    await userEvent.type(screen.getByPlaceholderText(/Tell us about your motivation/), 'I want to gain practical experience and useful feedback.');
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(screen.getByRole('button', { name: 'Submit Application' }));

    expect(await screen.findByText(/application and internship pass receipt/i)).toBeVisible();
    expect(apiMock.post).toHaveBeenCalledWith('/internships/program-id/applications', expect.objectContaining({
      motivation: 'I want to gain practical experience and useful feedback.',
      agreeToTerms: true,
    }));
  });

  it('wraps long task text so the task detail layout can shrink on mobile', async () => {
    const longText = 'taskcontent'.repeat(40);
    apiMock.get.mockImplementation(async (url) => {
      if (url === '/auth/me') return { data: { data: { user: null } } };
      if (url === '/student/internship/tasks/task-one') {
        return {
          data: {
            data: {
              task: {
                id: 'task-one',
                title: 'Build a project',
                description: longText,
                instructions: longText,
                requirements: [longText],
                acceptanceCriteria: [longText],
                skills: [],
                resources: [],
                attachment: null,
                submissionTypes: ['text'],
                weekNumber: 1,
                slotNumber: 1,
                dueAt: '2026-12-17T18:59:00.000Z',
                maxMarks: 10,
                isRequired: true,
                status: 'published',
              },
              program: { timezone: 'Asia/Karachi' },
              canSubmit: false,
              cannotSubmitReason: 'Submissions are not available.',
              submissionPolicy: {
                allowedFileTypes: ['pdf'],
                maxFileSizeMB: 2,
                maxFiles: 1,
                maxVersions: 1,
                lateSubmissionPolicy: 'accept_flagged',
              },
            },
          },
        };
      }
      if (url === '/student/internship/tasks/task-one/submissions') return { data: { data: [] } };
      throw new Error(`unexpected GET ${url}`);
    });

    renderWithProviders(
      <Routes>
        <Route path="/student/internship/tasks/:taskId" element={<InternshipTaskDetailPage />} />
      </Routes>,
      { route: '/student/internship/tasks/task-one' }
    );

    const wrappedParagraphs = await screen.findAllByText(longText, { selector: 'p' });
    expect(wrappedParagraphs).toHaveLength(2);
    expect(wrappedParagraphs.every((paragraph) => paragraph.classList.contains('break-words'))).toBe(true);
  });

  it('keeps the notification panel within the mobile viewport', async () => {
    apiMock.get.mockImplementation(async (url) => {
      if (url === '/notifications/unread-count') return { data: { data: { unread: 1 } } };
      if (url === '/notifications') {
        return {
          data: {
            data: [{ id: 'notice-1', title: 'New task', message: 'A new task is available.', createdAt: '2026-12-11T00:00:00.000Z', isRead: false }],
            meta: { unread: 1 },
          },
        };
      }
      throw new Error(`unexpected GET ${url}`);
    });

    render(<MemoryRouter><NotificationBell /></MemoryRouter>);
    await userEvent.click(screen.getByRole('button', { name: /Notifications/ }));

    expect(await screen.findByText('A new task is available.')).toBeVisible();
    const dropdown = screen.getByText('A new task is available.').closest('.card');
    expect(dropdown).toHaveClass('fixed', 'inset-x-2', 'top-16');
  });

  it('displays the administrator-uploaded course outline image', async () => {
    apiMock.get.mockImplementation(async (url) => {
      if (url === '/auth/me') return { data: { data: { user: null } } };
      if (url === '/course-outlines') {
        return {
          data: {
            data: [
              { id: 'web-outline', title: 'Web Development', updatedAt: '2026-12-01T00:00:00.000Z', imageUrl: '/course-outlines/outline-id/image?v=2026-12-01T00%3A00%3A00.000Z' },
              { id: 'graphic-outline', title: 'Graphic Design', updatedAt: '2026-12-02T00:00:00.000Z', imageUrl: '/course-outlines/graphic-id/image?v=2026-12-01T00%3A00%3A00.000Z' },
              { id: 'internship-outline', title: 'Software Engineering', type: 'internship', updatedAt: '2026-12-04T00:00:00.000Z', imageUrl: '/course-outlines/internship-id/image' },
              { id: 'older-internship-outline', title: 'Data Analytics', type: 'internship', updatedAt: '2026-12-03T00:00:00.000Z', imageUrl: '/course-outlines/older-internship-id/image' },
            ],
          },
        };
      }
      throw new Error(`unexpected GET ${url}`);
    });

    renderWithProviders(
      <Routes>
        <Route path="/course-outlines" element={<CourseOutlinePage />} />
      </Routes>,
      { route: '/course-outlines' }
    );

    expect(await screen.findByRole('button', { name: 'View Web Development course outline' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'View Graphic Design course outline' })).toBeVisible();
    expect(screen.getAllByRole('button', { name: /View .* course outline/ })[0]).toHaveAccessibleName('View Graphic Design course outline');
    await userEvent.click(screen.getByRole('button', { name: 'View Web Development course outline' }));
    expect(screen.getByRole('dialog', { name: 'Web Development Course Outline' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Web Development course outline' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Explore courses' })).toHaveAttribute('href', '/courses');
    await userEvent.click(screen.getByRole('button', { name: 'Maximize Web Development course outline' }));
    expect(screen.getByRole('button', { name: 'Restore Web Development course outline' })).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Internships' }));
    expect(screen.getAllByRole('button', { name: /View .* internship outline/ }).map((button) => button.getAttribute('aria-label'))).toEqual([
      'View Software Engineering internship outline',
      'View Data Analytics internship outline',
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'View Software Engineering internship outline' }));
    expect(screen.getByRole('link', { name: 'Explore internships' })).toHaveAttribute('href', '/internship');
  });

  it('uses the nested enrollment state to show an active course subscription', async () => {
    apiMock.get.mockImplementation(async (url) => {
      if (url === '/auth/me') return { data: { data: { user: null } } };
      if (url === '/courses/course-one') {
        return {
          data: {
            data: {
              id: 'course-id',
              slug: 'course-one',
              title: 'Course One',
              shortDescription: 'A practical course',
              description: 'Course description',
              category: 'Web Development',
              level: 'beginner',
              language: 'English',
              lessonCount: 1,
              durationSeconds: 600,
              rating: null,
              reviewCount: 0,
              videoCourseFee: 2000,
              liveCourseFee: 3000,
              certificateFee: 1000,
              isSample: false,
              modules: [{
                id: 'module-id',
                title: 'Module One',
                lessons: [{ id: 'lesson-id', title: 'Lesson One', durationSeconds: 600, isPreview: false, isCompleted: false }],
              }],
              reviews: [],
              related: [],
              viewer: {
                isEnrolled: true,
                enrollment: { id: 'enrollment-id', status: 'active', learningMode: 'video', paymentStatus: 'pending', accessActive: true },
                completedLessons: 0,
                totalLessons: 1,
                progress: 0,
                nextLessonId: 'lesson-id',
                inWishlist: false,
                canManage: false,
              },
            },
          },
        };
      }
      throw new Error(`unexpected GET ${url}`);
    });
    renderWithProviders(
      <Routes>
        <Route path="/courses/:slug" element={<CourseDetailPage />} />
      </Routes>,
      { route: '/courses/course-one' }
    );
    expect(await screen.findByRole('link', { name: 'Start Learning' })).toHaveAttribute('href', '/learn/course-one/lesson-id');
    expect(screen.queryByRole('link', { name: 'View payment status' })).not.toBeInTheDocument();
  });

  it('shows only charges not covered by the learner subscription', async () => {
    mockCourseDetail({ videoSubscriptionAccess: true });
    renderWithProviders(
      <Routes>
        <Route path="/courses/:slug" element={<CourseDetailPage />} />
      </Routes>,
      { route: '/courses/course-one' }
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Log in to Enroll' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByText(/PKR 2,000/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/PKR 3,000/)).not.toHaveLength(0);
    expect(screen.queryByText(/Certificate PKR 1,000/)).not.toBeInTheDocument();
  });

  it('hides all prices when Premium covers both course options', async () => {
    mockCourseDetail({ videoSubscriptionAccess: true, liveSubscriptionAccess: true });
    renderWithProviders(
      <Routes>
        <Route path="/courses/:slug" element={<CourseDetailPage />} />
      </Routes>,
      { route: '/courses/course-one' }
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Log in to Enroll' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByText(/PKR/)).not.toBeInTheDocument();
  });

  it('lets learners choose either free course option without a subscription', async () => {
    mockCourseDetail({ videoCourseFee: 0, liveCourseFee: 0, certificateFee: 0 });
    renderWithProviders(
      <Routes>
        <Route path="/courses/:slug" element={<CourseDetailPage />} />
      </Routes>,
      { route: '/courses/course-one' }
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Log in to Enroll' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getAllByText('Free')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /Learn with video lessons/ })).toBeEnabled();
    const liveOption = screen.getByRole('button', { name: /Learn live with an experienced tutor/ });
    expect(liveOption).toBeEnabled();
    expect(liveOption).toHaveTextContent(/Next batch starts/);
    expect(liveOption).toHaveTextContent(/Class times for this batch have not been published yet/);
    expect(screen.queryByText(/subscription required/i)).not.toBeInTheDocument();
  });

  it('previews the next live batch timetable before enrollment without exposing meeting links', async () => {
    mockCourseDetail({
      nextLiveBatchSessions: [{
        id: 'session-one',
        title: 'Live class 1',
        startsAt: '2026-12-16T07:00:00.000Z',
        durationMinutes: 60,
      }],
    });
    renderWithProviders(
      <Routes>
        <Route path="/courses/:slug" element={<CourseDetailPage />} />
      </Routes>,
      { route: '/courses/course-one' }
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Log in to Enroll' }));
    const liveOption = await screen.findByRole('button', { name: /Learn live with an experienced tutor/ });
    expect(liveOption).toHaveTextContent('Live class 1');
    expect(liveOption).toHaveTextContent('60 minutes');
    expect(liveOption).toHaveTextContent(/local timezone/);
    expect(liveOption).not.toHaveTextContent(/meet\.google\.com/);
  });

  it('disables video enrollment without uploaded lessons while keeping live enrollment free of certificate fees', async () => {
    mockCourseDetail({ hasVideoLessons: false });
    renderWithProviders(
      <Routes>
        <Route path="/courses/:slug" element={<CourseDetailPage />} />
      </Routes>,
      { route: '/courses/course-one' }
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Log in to Enroll' }));
    const videoOption = screen.getByRole('button', { name: /Learn with video lessons/ });
    const liveOption = screen.getByRole('button', { name: /Learn live with an experienced tutor/ });
    expect(videoOption).toBeDisabled();
    expect(screen.getByText('No video lectures have been uploaded yet.')).toBeInTheDocument();
    expect(liveOption).toBeEnabled();
    expect(liveOption).not.toHaveTextContent(/Certificate PKR/);
  });

  it('shows older internship certificates alongside the current enrollment', async () => {
    apiMock.get.mockImplementation(async (url) => {
      if (url === '/auth/me') return { data: { data: { user: null } } };
      if (url === '/student/courses') return { data: { data: [] } };
      if (url === '/student/internship/certificate') {
        return {
          data: {
            data: {
              enrollment: { id: 'current-enrollment', endDate: '2026-12-01', program: { title: 'Current Program' } },
              results: {
                outcome: 'in_progress',
                checks: [],
                completionProgress: 50,
                finalScore: null,
                provisionalScore: 60,
                scoreIsFinal: false,
                threshold: 70,
                counts: { approved: 1, totalRequired: 2 },
                policy: { explanation: 'Required task assessments determine your final score.' },
                marks: { earned: 3, possible: 5 },
              },
              certificate: null,
              certificates: [{
                id: 'old-certificate',
                enrollmentId: 'old-enrollment',
                certificateNumber: 'G360-2026-ABCDEFGH',
                programTitle: 'Previously Completed Program',
                track: 'Web Development',
                issuedAt: '2026-10-01',
                status: 'valid',
                verificationPath: '/verify-certificate/G360-2026-ABCDEFGH',
                certificatePayment: { required: false, status: null },
              }],
              certificatePayment: null,
              voucherApplied: false,
              availableVouchers: [],
            },
          },
        };
      }
      throw new Error(`unexpected GET ${url}`);
    });

    renderWithProviders(<InternshipCertificatePage />, { route: '/student/certificates' });
    expect(await screen.findByText('Other internship certificates')).toBeInTheDocument();
    expect(screen.getByText('Previously Completed Program')).toBeInTheDocument();
    expect(screen.getByText('G360-2026-ABCDEFGH')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download Certificate (PDF)' })).toBeEnabled();
  });

  it('Login validates input before calling the API', async () => {
    renderWithProviders(<LoginPage />, { route: '/login' });
    await userEvent.click(await screen.findByRole('button', { name: 'Login' }));
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(screen.getByText('Password is required')).toBeInTheDocument();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('Login shows the server error for wrong credentials', async () => {
    apiMock.post.mockRejectedValueOnce(new ApiError({ status: 401, code: 'UNAUTHENTICATED', message: 'Incorrect email or password.' }));
    renderWithProviders(<LoginPage />, { route: '/login' });
    await userEvent.type(await screen.findByLabelText('Email address'), 'a@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'WrongPass1');
    await userEvent.click(screen.getByRole('button', { name: 'Login' }));
    expect(await screen.findByText('Incorrect email or password.')).toBeInTheDocument();
    expect(apiMock.post).toHaveBeenCalledWith('/auth/login', { email: 'a@example.com', password: 'WrongPass1' });
  });

  it('RequireAuth redirects anonymous users to login with a return path', async () => {
    renderWithProviders(
      <Routes>
        <Route element={<RequireAuth />}>
          <Route path="/student" element={<p>Secret dashboard</p>} />
        </Route>
        <Route path="/login" element={<p>Login screen</p>} />
      </Routes>,
      { route: '/student' }
    );
    expect(await screen.findByText('Login screen')).toBeInTheDocument();
    expect(screen.queryByText('Secret dashboard')).not.toBeInTheDocument();
  });

  it('RequireAuth blocks users without the required permission', async () => {
    apiMock.get.mockImplementation(async (url) => {
      if (url === '/auth/me') return { data: { data: { user: { id: '1', name: 'S', role: 'student', permissions: ['learning:use'] } } } };
      throw new Error('unexpected');
    });
    renderWithProviders(
      <Routes>
        <Route element={<RequireAuth permissions={['courses:manage']} />}>
          <Route path="/admin" element={<p>Admin area</p>} />
        </Route>
        <Route path="/access-denied" element={<p>Access denied</p>} />
      </Routes>,
      { route: '/admin' }
    );
    expect(await screen.findByText('Access denied')).toBeInTheDocument();
  });

  it('certificate verification shows a revoked certificate as invalid', async () => {
    apiMock.get.mockImplementation(async (url) => {
      if (url === '/auth/me') return { data: { data: { user: null } } };
      if (url.startsWith('/certificates/verify/')) {
        return { data: { data: { valid: false, status: 'revoked', certificateNumber: 'G360-2026-ABCDEFGH', holderName: 'Sara Demo', programTitle: 'Web Dev', track: 'Web Development', startDate: '2026-01-05', endDate: '2026-03-27', completionDate: '2026-03-27', issuedAt: '2026-04-01T00:00:00Z', revokedAt: '2026-05-01T00:00:00Z' } } };
      }
      throw new Error('unexpected');
    });
    renderWithProviders(
      <Routes>
        <Route path="/verify-certificate/:certificateId" element={<VerifyCertificatePage />} />
      </Routes>,
      { route: '/verify-certificate/G360-2026-ABCDEFGH' }
    );
    await waitFor(() => expect(screen.getByText('This certificate has been revoked')).toBeInTheDocument());
    expect(screen.getByText('Sara Demo')).toBeInTheDocument();
  });
});
