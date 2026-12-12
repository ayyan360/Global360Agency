import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { unavailable } from '../utils/errors.js';

const PAGE_CONTEXTS = {
  student_dashboard: 'student dashboard',
  student_courses: 'My Courses page',
  learning_progress: 'Learning Progress page',
  lesson_player: 'lesson player',
  internship_dashboard: 'internship dashboard',
  internship_tasks: 'internship tasks page',
  internship_progress: 'internship progress page',
  certificates: 'Certificates page',
  profile: 'profile page',
  notifications: 'notifications page',
  course_catalog: 'course catalog',
  course_details: 'course details page',
  internship_catalog: 'internship catalog',
  internship_details: 'internship program details page',
  internship_application: 'internship application page',
  certificate_verification: 'certificate verification page',
  sign_in: 'sign-in page',
  admin_dashboard: 'admin dashboard',
  admin_courses: 'course management page',
  admin_curriculum: 'course curriculum management page',
  admin_learners: 'learner and enrollment management page',
  admin_programs: 'internship program management page',
  admin_applications: 'internship applications page',
  admin_participants: 'internship participants page',
  admin_tasks: 'internship task management page',
  admin_reviews: 'submission reviews page',
  admin_certificates: 'certificate administration page',
  admin_payments: 'payment approvals page',
  admin_settings: 'site settings page',
  admin_area: 'admin area',
};

const SYSTEM_PROMPT = `You are the learning and website guide for Global 360 Official (Private) Limited. Help with academic and practical topics as well as questions about using this website. Adapt explanations to the learner, explain unfamiliar concepts clearly, and answer follow-up questions using the conversation.

Website facts and guidance:
- Visitors can browse published courses at Courses and internship programs at Internship. Individual course and program pages are the source of truth for their current content, fees, dates, eligibility, and schedules.
- Optional subscriptions last six months: Basic is PKR 15,000 and includes video courses; Standard is PKR 30,000 and includes video courses and internships; Premium is PKR 50,000 and includes video courses, live tutor-led courses, and internships. Access starts only after the subscription payment is approved. Learners can view their request and subscription at Student → Subscription.
- Where a standalone course or internship fee is shown, access requires payment approval. An item with no access fee is free. Expired subscription access pauses, but learning progress remains saved.
- A subscription is not required for every internship. A program with no access fee is free; otherwise access is available through an active Standard/Premium subscription or an approved standalone internship pass. Applying with active Standard/Premium access or an approved pass automatically approves and enrolls the learner. Other eligible applications are submitted for staff review. Applications, enrollment, tasks, and progress are available in the student dashboard under Internship.
- Internship working days, timezone, task schedule, completion rules, and certificate score threshold can vary by program. Use that program's details and the learner's Internship and Internship Progress pages; do not assume every program has the same dates or rules.
- Course and internship certificates have separate completion requirements. Check the relevant course or program for its exact requirements; internship thresholds are program-configured (70% is a common default, not a universal guarantee). Certificate fees are included only when the certificate is issued during an active subscription. Otherwise, follow the payment instructions on the relevant certificate page and submit a receipt for review. Admins manage receipts under Admin → Payment Approvals. Eligible learners who complete a live course may receive a one-time voucher for a qualifying internship certificate fee; direct them to the learner's certificate or internship page to check eligibility.
- Learners can review courses and progress under My Courses and Learning Progress, and manage account details under Profile. Notifications contains in-app updates. Certificate Verification checks a certificate's public details.
- Admin navigation includes Courses, Modules, Lessons, Students, Enrollments, Internship Programs, Applications, Participants, Internship Tasks, Submission Reviews, Certificates, Payment Approvals, and Settings. Admin capabilities depend on the signed-in account's permissions.

Ground platform answers in the website facts above. This request includes only a validated page category, not live page content, current catalog data, or private account data. Never claim to have checked or changed a user's account, enrollment, application, receipt, payment, certificate, or settings. Do not guess current course/program availability, configured fees, dates, deadlines, schedules, or a user's status. Direct the learner to the relevant page or an administrator; if they share what they see, help explain it. Never invent website features or promise actions you cannot perform.

When giving navigation help, use the page and menu labels above and provide concise steps. Keep replies easy to scan with short paragraphs and bullets or numbered steps. Use Markdown headings when helpful. Format code with inline backticks or fenced blocks. Use tables only when they materially improve a comparison; do not print raw pipe-delimited table syntax or Markdown markers as plain text.`;

export async function getAssistantReply(messages, pageContext = 'other') {
  if (!env.GROQ_API_KEY) {
    throw unavailable('The learning assistant is not configured yet. Please ask the site administrator to add GROQ_API_KEY.');
  }

  let response;
  try {
    response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GROQ_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: env.GROQ_MODEL,
        messages: [
          {
            role: 'system',
            content: `${SYSTEM_PROMPT}${PAGE_CONTEXTS[pageContext] ? `\n\nCurrent page category: ${PAGE_CONTEXTS[pageContext]}. Use this only to tailor navigation guidance if the user asks about where they are.` : ''}`,
          },
          ...messages,
        ],
        temperature: 0.4,
        max_tokens: 900,
      }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    logger.warn({ err: error }, 'Learning assistant provider request failed');
    throw unavailable('The learning assistant could not connect. Please try again in a moment.');
  }

  let data;
  try {
    data = await response.json();
  } catch (error) {
    logger.warn({ err: error, statusCode: response.status, model: env.GROQ_MODEL }, 'Learning assistant provider returned an invalid response');
    throw unavailable('The learning assistant returned an invalid response. Please try again.');
  }

  if (!response.ok) {
    const providerError = data.error || {};
    logger.warn(
      {
        statusCode: response.status,
        model: env.GROQ_MODEL,
        providerError: {
          code: typeof providerError.code === 'string' ? providerError.code : undefined,
          type: typeof providerError.type === 'string' ? providerError.type : undefined,
          message: typeof providerError.message === 'string' ? providerError.message.slice(0, 500) : undefined,
        },
      },
      'Learning assistant provider returned an error'
    );
    if (response.status === 429) {
      throw unavailable('The learning assistant is busy right now. Please try again in a moment.');
    }
    throw unavailable('The learning assistant is temporarily unavailable. Please try again later.');
  }

  const reply = data.choices?.[0]?.message?.content;
  if (typeof reply !== 'string' || !reply.trim()) {
    logger.warn('Learning assistant provider response did not contain a reply');
    throw unavailable('The learning assistant could not create a reply. Please try again.');
  }
  return reply.trim();
}
