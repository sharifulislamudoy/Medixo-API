// app/api/settings/route.ts

import { getServerSession } from '../../lib/context';
import { prisma } from '../../lib/prisma';

export async function GET() {
  const settings = await prisma.siteSettings.findFirst();
  return Response.json(settings || {
    dailyCutoffHour: 11,
    dailyCutoffMinute: 0,
    minFirstOrderAmount: 0,
    orderOffStart: null,
    orderOffEnd: null,
    morningCutoffMinutes: 360,
    eveningCutoffMinutes: 720,
  });
}

export async function PUT(req: Request) {
  const session = await getServerSession();
  if (!session || session.user.role !== 'ADMIN') {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await req.json();
  const { dailyCutoffHour, dailyCutoffMinute, minFirstOrderAmount, orderOffStart, orderOffEnd, morningCutoffMinutes, eveningCutoffMinutes } = body;

  // Upsert the single settings row
  const existing = await prisma.siteSettings.findFirst();

  // Delivery cutoffs: minutes after midnight (Dhaka). A page that does not send them keeps the saved ones.
  const morning = morningCutoffMinutes ?? existing?.morningCutoffMinutes ?? 360;
  const evening = eveningCutoffMinutes ?? existing?.eveningCutoffMinutes ?? 720;
  if (![morning, evening].every((m) => Number.isInteger(m) && m >= 0 && m < 24 * 60))
    return Response.json({ error: 'Choose a valid cutoff time for Morning and Evening.' }, { status: 400 });
  if (morning >= evening)
    return Response.json({ error: 'The Morning cutoff must be earlier than the Evening cutoff.' }, { status: 400 });

  let settings;
  if (existing) {
    settings = await prisma.siteSettings.update({
      where: { id: existing.id },
      data: {
        dailyCutoffHour: dailyCutoffHour ?? existing.dailyCutoffHour,
        dailyCutoffMinute: dailyCutoffMinute ?? existing.dailyCutoffMinute,
        minFirstOrderAmount: minFirstOrderAmount ?? existing.minFirstOrderAmount,
        orderOffStart: orderOffStart !== undefined ? (orderOffStart ? new Date(orderOffStart) : null) : existing.orderOffStart,
        orderOffEnd: orderOffEnd !== undefined ? (orderOffEnd ? new Date(orderOffEnd) : null) : existing.orderOffEnd,
        morningCutoffMinutes: morning,
        eveningCutoffMinutes: evening,
      },
    });
  } else {
    settings = await prisma.siteSettings.create({
      data: {
        dailyCutoffHour: dailyCutoffHour ?? 11,
        dailyCutoffMinute: dailyCutoffMinute ?? 0,
        minFirstOrderAmount: minFirstOrderAmount ?? 0,
        orderOffStart: orderOffStart ? new Date(orderOffStart) : null,
        orderOffEnd: orderOffEnd ? new Date(orderOffEnd) : null,
        morningCutoffMinutes: morning,
        eveningCutoffMinutes: evening,
      },
    });
  }

  return Response.json(settings);
}
