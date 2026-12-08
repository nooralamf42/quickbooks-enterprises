import { NextRequest, NextResponse } from 'next/server';
// import { Resend } from 'resend'; // STOPGAP: commented while the Resend account is
// under review (suspended 2026-08-25). Restore this import when reactivated.
import { sendEmail } from '@/app/lib/emailSender';
import { renderPaymentReceiptEmailHtml, renderPaymentFailedEmailHtml, renderRefundEmailHtml, renderFeedbackEmailHtml, renderQueryEmailHtml, getReminderEmailBranding } from '@/app/lib/emailTemplates';
import { msg91ReceiptPayload, msg91ReminderPayload, msg91RefundPayload, msg91SurveyPayload, msg91QueryPayload } from '@/app/lib/msg91';
import { logEmailSent } from '@/app/lib/emailLog';
import { normalizeSecurityPin } from '@/app/lib/securityPin';

// NOTE: app/lib/surveyEmailTemplate.ts (an earlier draft that copied Intuit's own "How
// did we do?" survey email verbatim — including their real spoof@intuit.com report
// address, their legal-notice links, and their copyright footer) is intentionally not
// imported here. Sending that from this domain would impersonate Intuit's own support
// org, not just use QuickBooks branding like the rest of this app does. Use
// renderFeedbackEmailHtml below instead — same idea (NPS request, survey link), but
// honestly from us.

export async function POST(req: NextRequest) {
  try {
    const authHeader = req.headers.get('Authorization');
    const expectedPass = process.env.NEXT_PUBLIC_ENCODED_ADMIN_PASSWORD;

    if (!authHeader || authHeader !== `Bearer ${expectedPass}`) {
      return NextResponse.json({ error: 'Unauthorized access' }, { status: 401 });
    }

    // if (!process.env.RESEND_API_KEY) { // STOPGAP: no upfront token guard — a missing
    //   return NextResponse.json({ error: 'RESEND_API_KEY not configured' }, { status: 500 }); // token now surfaces per-send from sendEmail() itself, whichever provider is active.
    // }

    const body = await req.json();
    const { type, toEmail, customerName, companyName, orderId, planDetails, paymentMethodLabel, licenseNumber, productNumber, numUsers, contractYears } = body;

    if (!toEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toEmail)) {
      return NextResponse.json({ error: 'A valid recipient email is required' }, { status: 400 });
    }
    if (type !== 'success' && type !== 'failed' && type !== 'refund' && type !== 'survey' && type !== 'query') {
      return NextResponse.json({ error: 'type must be "success", "failed", "refund", "survey", or "query"' }, { status: 400 });
    }

    // const resend = new Resend(process.env.RESEND_API_KEY); // STOPGAP: see sendEmail() below — dispatches to Postmark or MailerSend, switchable from the admin panel.
    const name = (customerName || '').trim() || 'there';
    const fallbackOrderId = orderId || `MANUAL-${Date.now().toString(36).toUpperCase()}`;

    if (type === 'success') {
      const { amountUSD, paidAt, dueDate, securityPin } = body;
      if (amountUSD === undefined || amountUSD === null || isNaN(Number(amountUSD))) {
        return NextResponse.json({ error: 'amountUSD is required' }, { status: 400 });
      }
      // Marked required on the Send form too, but re-checked here: the form is not the only
      // thing that can POST to this route, and a receipt without its pin row is a silent miss.
      const pin = normalizeSecurityPin(securityPin);
      if (!pin) {
        return NextResponse.json({ error: 'A security pin of up to 4 digits is required' }, { status: 400 });
      }

      // STOPGAP: original Resend call, restore when the account is reactivated —
      // const { data } = await resend.emails.send({
      //   from: 'QuickBooks Enterprise <notifications@quickbooks-enterprises.com>',
      //   // notifications@ has no mailbox and no receiving MX — without this, a customer
      //   // reply either bounces or silently vanishes. billing@ is the one that's monitored.
      //   replyTo: 'billing@quickbooks-enterprises.com',
      //   to: toEmail,
      //   subject: 'We received your QuickBooks Enterprise payment!',
      //   html: renderPaymentReceiptEmailHtml({ ... }),
      // });
      const receiptData = {
        customerName: name,
        toEmail,
        companyName,
        orderId: fallbackOrderId,
        paidAt: paidAt ? new Date(paidAt) : new Date(),
        amountUSD: Number(amountUSD),
        paymentMethodLabel: paymentMethodLabel || 'Card on file',
        planDetails,
        licenseNumber: licenseNumber || undefined,
        productNumber: productNumber || undefined,
        numUsers: numUsers !== undefined && numUsers !== null && numUsers !== '' ? Number(numUsers) : undefined,
        contractYears: contractYears !== undefined && contractYears !== null && contractYears !== '' ? Number(contractYears) : undefined,
        dueDate: dueDate ? new Date(dueDate) : undefined,
        securityPin: pin,
      };
      const { data, error, provider, html } = await sendEmail({
        from: 'Intuit QuickBooks <notifications@quickbooks-enterprises.com>',
        replyTo: 'billing@quickbooks-enterprises.com',
        to: toEmail,
        subject: 'We received your QuickBooks Enterprise payment!',
        html: renderPaymentReceiptEmailHtml(receiptData),
        msg91: msg91ReceiptPayload(receiptData),
      });

      // Pre-existing gap, not new to this Postmark swap: this route never checked the
      // provider's error before, so a rejected send still returned { success: true }.
      // Surfacing it now since Postmark's sandbox mode (pending approval) makes rejections
      // routine rather than rare.
      if (error) {
        return NextResponse.json({ error: error.message || 'Email provider rejected the send' }, { status: 502 });
      }

      await logEmailSent({
        type: 'receipt',
        toEmail,
        customerName: name,
        orderId: fallbackOrderId,
        planDetails,
        amountUSD: Number(amountUSD),
        subject: 'We received your QuickBooks Enterprise payment!',
        trigger: 'admin-manual',
        providerMessageId: data?.id,
        provider,
        html,
      });
      // No internal payment-notification alert here on purpose — that's reserved for real
      // payment events (the gateway webhooks). A manual/admin-triggered receipt send isn't
      // a new payment, so it shouldn't re-notify the business as if one just happened.
    } else if (type === 'refund') {
      const { refundAmountUSD, refundedAt, reason } = body;
      if (refundAmountUSD === undefined || refundAmountUSD === null || isNaN(Number(refundAmountUSD))) {
        return NextResponse.json({ error: 'refundAmountUSD is required' }, { status: 400 });
      }

      const refundData = {
        customerName: name,
        toEmail,
        companyName,
        orderId: fallbackOrderId,
        refundedAt: refundedAt ? new Date(refundedAt) : new Date(),
        refundAmountUSD: Number(refundAmountUSD),
        paymentMethodLabel: paymentMethodLabel || 'Card on file',
        planDetails,
        reason: reason || undefined,
      };
      const { data, error, provider, html } = await sendEmail({
        from: 'Intuit QuickBooks <notifications@quickbooks-enterprises.com>',
        replyTo: 'billing@quickbooks-enterprises.com',
        to: toEmail,
        subject: 'Your QuickBooks Enterprise refund has been processed',
        html: renderRefundEmailHtml(refundData),
        msg91: msg91RefundPayload(refundData),
      });

      if (error) {
        return NextResponse.json({ error: error.message || 'Email provider rejected the send' }, { status: 502 });
      }

      await logEmailSent({
        type: 'refund',
        toEmail,
        customerName: name,
        orderId: fallbackOrderId,
        planDetails,
        amountUSD: Number(refundAmountUSD),
        subject: 'Your QuickBooks Enterprise refund has been processed',
        trigger: 'admin-manual',
        providerMessageId: data?.id,
        provider,
        html,
      });
    } else if (type === 'failed') {
      const { amountDueUSD, cancellationDate, updateUrl, dueDate } = body;
      if (amountDueUSD === undefined || amountDueUSD === null || isNaN(Number(amountDueUSD))) {
        return NextResponse.json({ error: 'amountDueUSD is required' }, { status: 400 });
      }
      if (!cancellationDate || !dueDate) {
        return NextResponse.json({ error: 'cancellationDate and dueDate are required' }, { status: 400 });
      }

      // STOPGAP: original Resend call, restore when the account is reactivated —
      // const { data } = await resend.emails.send({
      //   from: 'QuickBooks Enterprise <notifications@quickbooks-enterprises.com>',
      //   // notifications@ has no mailbox and no receiving MX — without this, a customer
      //   // reply either bounces or silently vanishes. billing@ is the one that's monitored.
      //   replyTo: 'billing@quickbooks-enterprises.com',
      //   to: toEmail,
      //   subject: 'Action needed: update your QuickBooks Enterprise payment method',
      //   html: renderPaymentFailedEmailHtml({ ... }),
      // });
      // Payroll reminders get a different subject/sender (Intuit-run subscription framing)
      // than every other reminder — see getReminderEmailBranding(). Receipts are unaffected.
      const branding = getReminderEmailBranding(planDetails);
      const reminderData = {
        customerName: name,
        toEmail,
        companyName,
        orderId: fallbackOrderId,
        amountDueUSD: Number(amountDueUSD),
        paymentMethodLabel: paymentMethodLabel || 'the payment method on file',
        cancellationDate: new Date(cancellationDate),
        dueDate: new Date(dueDate),
        planDetails,
        numUsers: numUsers !== undefined && numUsers !== null && numUsers !== '' ? Number(numUsers) : undefined,
        contractYears: contractYears !== undefined && contractYears !== null && contractYears !== '' ? Number(contractYears) : undefined,
        updateUrl: updateUrl || undefined,
      };
      const { data, error, provider, html } = await sendEmail({
        from: branding.from,
        replyTo: 'billing@quickbooks-enterprises.com',
        to: toEmail,
        subject: branding.subject,
        html: renderPaymentFailedEmailHtml(reminderData),
        msg91: msg91ReminderPayload(reminderData),
      });

      if (error) {
        return NextResponse.json({ error: error.message || 'Email provider rejected the send' }, { status: 502 });
      }

      await logEmailSent({
        type: 'reminder',
        toEmail,
        customerName: name,
        orderId: fallbackOrderId,
        planDetails,
        amountUSD: Number(amountDueUSD),
        subject: branding.subject,
        trigger: 'admin-manual',
        providerMessageId: data?.id,
        provider,
        html,
      });
    } else if (type === 'survey') {
      const surveyData = {
        customerName: name === 'there' ? '' : name,
        toEmail,
        companyName: companyName || undefined,
      };
      const { data, error, provider, html } = await sendEmail({
        from: 'QuickBooks Enterprise <notifications@quickbooks-enterprises.com>',
        replyTo: 'billing@quickbooks-enterprises.com',
        to: toEmail,
        subject: 'We would like your feedback',
        html: renderFeedbackEmailHtml(surveyData),
        msg91: msg91SurveyPayload(surveyData),
      });

      if (error) {
        return NextResponse.json({ error: error.message || 'Email provider rejected the send' }, { status: 502 });
      }

      await logEmailSent({
        type: 'survey',
        toEmail,
        customerName: name,
        orderId: fallbackOrderId,
        planDetails,
        amountUSD: 0,
        subject: 'We would like your feedback',
        trigger: 'admin-manual',
        providerMessageId: data?.id,
        provider,
        html,
      });
    } else if (type === 'query') {
      const { subject, bodyText } = body;
      if (!subject || !String(subject).trim()) {
        return NextResponse.json({ error: 'A subject/title is required' }, { status: 400 });
      }
      if (!bodyText || !String(bodyText).trim()) {
        return NextResponse.json({ error: 'Message body is required' }, { status: 400 });
      }

      const queryData = {
        customerName: name === 'there' ? '' : name,
        toEmail,
        companyName: companyName || undefined,
        subject: String(subject).trim(),
        bodyText: String(bodyText),
      };
      const { data, error, provider, html } = await sendEmail({
        from: 'QuickBooks Enterprise <notifications@quickbooks-enterprises.com>',
        replyTo: 'billing@quickbooks-enterprises.com',
        to: toEmail,
        subject: String(subject).trim(),
        html: renderQueryEmailHtml(queryData),
        msg91: msg91QueryPayload(queryData),
      });

      if (error) {
        return NextResponse.json({ error: error.message || 'Email provider rejected the send' }, { status: 502 });
      }

      await logEmailSent({
        type: 'query',
        messageBody: String(bodyText),
        toEmail,
        customerName: name,
        orderId: fallbackOrderId,
        // A query email isn't about a plan. The admin form has no product picker for this type,
        // but its hidden Product state defaults to Silver, which used to get saved here and show
        // "QuickBooks Enterprise Silver Edition" on every query row in Email Logs. Never log one.
        planDetails: undefined,
        amountUSD: 0,
        subject: String(subject).trim(),
        trigger: 'admin-manual',
        providerMessageId: data?.id,
        provider,
        html,
      });
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error('[Send Custom Email] Error:', err);
    return NextResponse.json({ error: 'Internal server error', message: err.message }, { status: 500 });
  }
}
