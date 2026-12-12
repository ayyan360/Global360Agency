import { DateTime } from 'luxon';
import { Op } from 'sequelize';
import { CertificatePaymentRequest, InternshipProgram, sequelize, Subscription, User } from '../models/index.js';
import { conflict, forbidden, notFound } from '../utils/errors.js';
import { getSetting } from './settingsService.js';

export const SUBSCRIPTION_PLANS = {
  basic: { name: 'Basic', fee: 15000, includes: ['All video courses'] },
  standard: { name: 'Standard', fee: 30000, includes: ['All video courses', 'All internships'] },
  premium: { name: 'Premium', fee: 50000, includes: ['All video courses', 'All live courses', 'All internships'] },
};

const PLAN_RANK = { basic: 1, standard: 2, premium: 3 };
const ACTIVE_NOW = (now) => ({
  status: 'active',
  startsAt: { [Op.lte]: now },
  endsAt: { [Op.gt]: now },
});

export async function activeSubscription(userId, transaction, now = new Date()) {
  const subscriptions = await Subscription.findAll({
    where: { userId, ...ACTIVE_NOW(now) },
    order: [['endsAt', 'DESC']],
    ...(transaction ? { transaction } : {}),
  });
  return subscriptions.sort((a, b) => PLAN_RANK[b.plan] - PLAN_RANK[a.plan])[0] || null;
}

export async function hasSubscriptionAccess(userId, minimumPlan = 'basic', { transaction, now } = {}) {
  const subscription = await activeSubscription(userId, transaction, now);
  return Boolean(subscription && PLAN_RANK[subscription.plan] >= PLAN_RANK[minimumPlan]);
}

export async function hasInternshipAccess(userId, programId, { transaction, now } = {}) {
  const program = await InternshipProgram.findByPk(programId, { attributes: ['id', 'accessFee'], transaction });
  if (!program) return false;
  if (await hasSubscriptionAccess(userId, 'standard', { transaction, now })) return true;
  if (Number(program.accessFee) <= 0) return true;
  return Boolean(await CertificatePaymentRequest.findOne({
    where: { userId, internshipProgramId: programId, paymentPurpose: 'internship_access', status: 'approved' },
    attributes: ['id'],
    transaction,
  }));
}

export async function getSubscriptionSummary(userId) {
  const now = new Date();
  const subscriptions = await Subscription.findAll({
    where: { userId },
    order: [['createdAt', 'DESC']],
    limit: 10,
  });
  const current = subscriptions.find((item) =>
    item.status === 'active' && item.startsAt && item.endsAt &&
    new Date(item.startsAt) <= now && new Date(item.endsAt) > now
  ) || subscriptions.find((item) => item.status === 'pending') || null;
  const paymentRequest = current?.status === 'pending'
    ? await CertificatePaymentRequest.findOne({
        where: { userId, subscriptionId: current.id, paymentPurpose: 'subscription' },
        attributes: ['status', 'feeAmount', 'reviewNote', 'createdAt'],
      })
    : null;
  return {
    plans: SUBSCRIPTION_PLANS,
    current: current ? {
      id: current.id,
      plan: current.plan,
      planName: SUBSCRIPTION_PLANS[current.plan].name,
      status: current.status === 'active' && new Date(current.endsAt) <= now ? 'expired' : current.status,
      feeAmount: current.feeAmount,
      startsAt: current.startsAt,
      endsAt: current.endsAt,
      payment: current.status === 'pending' ? {
        required: true,
        amount: paymentRequest?.feeAmount ?? current.feeAmount,
        currency: 'PKR',
        status: paymentRequest?.status || null,
        reviewNote: paymentRequest?.reviewNote || null,
        submittedAt: paymentRequest?.createdAt || null,
        instructions: await getSetting('certificatePayments'),
      } : null,
    } : null,
    history: subscriptions.map((item) => ({
      id: item.id,
      plan: item.plan,
      planName: SUBSCRIPTION_PLANS[item.plan].name,
      status: item.status === 'active' && new Date(item.endsAt) <= now ? 'expired' : item.status,
      feeAmount: item.feeAmount,
      startsAt: item.startsAt,
      endsAt: item.endsAt,
    })),
  };
}

export async function createSubscriptionPurchase(userId, plan) {
  const now = new Date();
  return sequelize.transaction(async (transaction) => {
    const user = await User.findByPk(userId, {
      attributes: ['id'],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!user) throw notFound('Student account not found.');
    await Subscription.update(
      { status: 'expired' },
      {
        where: {
          userId,
          status: 'active',
          [Op.or]: [
            { startsAt: null },
            { startsAt: { [Op.gt]: now } },
            { endsAt: null },
            { endsAt: { [Op.lte]: now } },
          ],
        },
        transaction,
      }
    );
    const existing = await Subscription.findOne({
      where: {
        userId,
        [Op.or]: [
          ACTIVE_NOW(now),
          { status: 'pending' },
        ],
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing) throw conflict('You already have an active or pending subscription. Renew after it expires or finish your current payment.');
    return Subscription.create({
      userId,
      plan,
      status: 'pending',
      feeAmount: SUBSCRIPTION_PLANS[plan].fee,
    }, { transaction });
  });
}

export async function activateSubscription(subscriptionId, transaction) {
  const candidate = await Subscription.findByPk(subscriptionId, {
    attributes: ['id', 'userId'],
    transaction,
  });
  if (!candidate) throw conflict('This subscription payment is no longer awaiting approval.');
  const user = await User.findByPk(candidate.userId, {
    attributes: ['id'],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!user) throw notFound('Student account not found.');
  const startsAt = new Date();
  const subscription = await Subscription.findByPk(subscriptionId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!subscription || subscription.status !== 'pending') throw conflict('This subscription payment is no longer awaiting approval.');
  await Subscription.update(
    { status: 'expired' },
    {
      where: {
        userId: subscription.userId,
        status: 'active',
        [Op.or]: [
          { startsAt: null },
          { startsAt: { [Op.gt]: startsAt } },
          { endsAt: null },
          { endsAt: { [Op.lte]: startsAt } },
        ],
      },
      transaction,
    }
  );
  const active = await Subscription.findOne({
    where: { userId: subscription.userId, ...ACTIVE_NOW(startsAt) },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (active) throw conflict('A subscription is already active. The new plan can be activated after it expires.');
  const endsAt = DateTime.fromJSDate(startsAt).plus({ months: 6 }).toJSDate();
  await subscription.update({ status: 'active', startsAt, endsAt }, { transaction });
  return subscription;
}

export async function getInternshipAccessSummary(userId, programId) {
  const program = await InternshipProgram.findByPk(programId, { attributes: ['id', 'title', 'accessFee'] });
  if (!program) throw notFound('Internship program not found.');
  const subscription = await activeSubscription(userId);
  const pass = await CertificatePaymentRequest.findOne({
    where: { userId, internshipProgramId: programId, paymentPurpose: 'internship_access' },
    attributes: ['id', 'status', 'feeAmount', 'reviewNote', 'createdAt'],
  });
  const subscriptionAccess = Boolean(subscription && PLAN_RANK[subscription.plan] >= PLAN_RANK.standard);
  const freeAccess = Number(program.accessFee) <= 0;
  const entitled = Boolean(subscriptionAccess || pass?.status === 'approved' || freeAccess);
  return {
    programId,
    programTitle: program.title,
    entitled,
    accessSource: subscriptionAccess ? 'subscription' : pass?.status === 'approved' ? 'standalone' : freeAccess ? 'free' : null,
    payment: {
      required: !entitled && Number(program.accessFee) > 0,
      amount: pass?.status === 'pending' ? pass.feeAmount : Number(program.accessFee),
      currency: 'PKR',
      status: pass?.status || null,
      reviewNote: pass?.reviewNote || null,
      submittedAt: pass?.createdAt || null,
      instructions: !entitled && Number(program.accessFee) > 0 ? await getSetting('certificatePayments') : null,
    },
    subscription: subscription ? { plan: subscription.plan, endsAt: subscription.endsAt } : null,
  };
}

export async function assertInternshipAccess(userId, programId) {
  if (!(await hasInternshipAccess(userId, programId))) {
    throw forbidden('Use Standard/Premium access, an approved standalone pass, or choose a program with no access fee.');
  }
}
