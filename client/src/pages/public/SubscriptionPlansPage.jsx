import { Link } from 'react-router-dom';
import { Check, Crown } from 'lucide-react';
import { useDocumentTitle } from '../../hooks/useCommon.js';
import { ButtonLink, Card } from '../../components/common/ui.jsx';
import { useAuth } from '../../context/AuthContext.jsx';

const PLANS = [
  { id: 'basic', name: 'Basic', price: 15000, features: ['All video-lesson courses'] },
  { id: 'standard', name: 'Standard', price: 30000, features: ['All video-lesson courses', 'All internship programs'] },
  { id: 'premium', name: 'Premium', price: 50000, features: ['All video-lesson courses', 'All live tutor-led courses', 'All internship programs'] },
];

export default function SubscriptionPlansPage() {
  useDocumentTitle('Subscription Plans');
  const { user } = useAuth();
  const subscribePath = user ? '/student/subscription' : `/login?next=${encodeURIComponent('/student/subscription')}`;

  return (
    <div className="container-page space-y-10 py-12">
      <header className="mx-auto max-w-2xl text-center">
        <p className="eyebrow">Six-month access</p>
        <h1 className="section-title mt-2">Choose your learning plan</h1>
        <p className="mt-3 text-muted">Admin approval activates your subscription. Certificate fees are included for certificates issued during your active term.</p>
      </header>
      <div className="grid gap-5 lg:grid-cols-3">
        {PLANS.map((plan) => (
          <Card key={plan.id} className={plan.id === 'premium' ? 'border-primary/40 ring-1 ring-primary/20' : ''}>
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold">{plan.name}</h2>
              {plan.id === 'premium' && <Crown className="size-5 text-primary" aria-label="Premium" />}
            </div>
            <p className="mt-4 text-3xl font-bold">PKR {plan.price.toLocaleString()}<span className="text-sm font-normal text-muted"> / 6 months</span></p>
            <ul className="mt-5 space-y-3">
              {plan.features.map((feature) => <li key={feature} className="flex gap-2 text-sm text-muted"><Check className="size-4 shrink-0 text-success" />{feature}</li>)}
              <li className="flex gap-2 text-sm text-muted"><Check className="size-4 shrink-0 text-success" />Certificate fees during the active term</li>
            </ul>
            <ButtonLink to={subscribePath} className="mt-6 w-full">Choose {plan.name}</ButtonLink>
          </Card>
        ))}
      </div>
      <Card className="mx-auto max-w-3xl">
        <h2 className="font-semibold">Standalone access and expiry</h2>
        <p className="mt-2 text-sm leading-6 text-muted">
          You may buy individual course access or a one-internship pass where a standalone fee is shown. When a subscription expires, subscription-based access pauses; your learning progress remains saved and resumes when you renew or purchase access separately.
        </p>
      </Card>
      <p className="text-center text-sm text-muted">
        Need help choosing? <Link to="/contact" className="font-semibold text-primary hover:underline">Contact our team</Link>.
      </p>
    </div>
  );
}
