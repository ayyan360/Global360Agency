import { useState } from 'react';
import { Check, Crown } from 'lucide-react';
import { useApi } from '../../hooks/useApi.js';
import { useDocumentTitle } from '../../hooks/useCommon.js';
import { api } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import { Alert, Button, Card, ErrorState, PageHeader, PageLoader, StatusBadge } from '../../components/common/ui.jsx';
import { CertificatePaymentPanel } from '../../components/student/CertificatePaymentPanel.jsx';
import { formatDate } from '../../utils/format.js';

export default function SubscriptionPage() {
  useDocumentTitle('Subscriptions');
  const toast = useToast();
  const { data, loading, error, reload } = useApi('/student/subscription');
  const [busyPlan, setBusyPlan] = useState('');

  const purchase = async (plan) => {
    setBusyPlan(plan);
    try {
      await api.post('/student/subscriptions', { plan });
      toast.success('Subscription request created. Submit your payment receipt for admin approval.');
      await reload();
    } catch (requestError) {
      toast.error(requestError.message);
    } finally {
      setBusyPlan('');
    }
  };

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <PageLoader />;
  const active = data.current?.status === 'active';
  const pending = data.current?.status === 'pending';

  return (
    <div className="space-y-6">
      <PageHeader title="Learning subscriptions" description="Choose a six-month plan. Access starts after your payment is approved by our team." />
      {active && (
        <Alert tone="success" title={`${data.current.planName} subscription is active`}>
          Your access is active until {formatDate(data.current.endsAt)}. Your learning progress remains saved if your plan expires.
        </Alert>
      )}
      {pending && (
        <Card>
          <h2 className="font-semibold">{data.current.planName} subscription · PKR {Number(data.current.feeAmount).toLocaleString()}</h2>
          <p className="mt-1 text-sm text-muted">The six-month term begins after admin approval.</p>
          <CertificatePaymentPanel
            certificateType="subscription"
            certificateId={data.current.id}
            payment={data.current.payment}
            receiptEndpoint={`/student/subscriptions/${data.current.id}/payment-receipt`}
            heading="Complete your subscription payment"
            paymentLabel="six-month subscription fee"
            onSubmitted={reload}
          />
        </Card>
      )}
      {!active && !pending && (
        <div className="grid gap-4 lg:grid-cols-3">
          {Object.entries(data.plans).map(([key, plan]) => (
            <Card key={key} className={key === 'premium' ? 'border-primary/40 ring-1 ring-primary/20' : ''}>
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold">{plan.name}</h2>
                {key === 'premium' && <Crown className="size-5 text-primary" aria-label="Premium plan" />}
              </div>
              <p className="mt-3 text-3xl font-bold">PKR {Number(plan.fee).toLocaleString()}<span className="text-sm font-normal text-muted"> / 6 months</span></p>
              <ul className="mt-5 space-y-3">
                {plan.includes.map((benefit) => (
                  <li key={benefit} className="flex items-start gap-2 text-sm text-muted">
                    <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" /> {benefit}
                  </li>
                ))}
                <li className="flex items-start gap-2 text-sm text-muted">
                  <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" /> Certificate fees included for certificates issued during your active term
                </li>
              </ul>
              <Button className="mt-6 w-full" disabled={Boolean(data.current)} loading={busyPlan === key} onClick={() => purchase(key)}>
                Choose {plan.name}
              </Button>
            </Card>
          ))}
        </div>
      )}
      <Card>
        <h2 className="font-semibold">Standalone access</h2>
        <p className="mt-1 text-sm leading-6 text-muted">
          Plans bundle access. You can also enroll without a subscription; configured standalone fees require payment, and items with no fee are free.
        </p>
      </Card>
      {data.history?.length > 0 && (
        <Card>
          <h2 className="font-semibold">Subscription history</h2>
          <ul className="mt-3 divide-y divide-line">
            {data.history.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <span>{item.planName} · PKR {Number(item.feeAmount).toLocaleString()}</span>
                <span className="flex items-center gap-3"><StatusBadge status={item.status} />{item.endsAt && <span className="text-muted">Until {formatDate(item.endsAt)}</span>}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
