// Shared transactional email templates, styled to match the polished look
// of Intuit's own account emails: dark header bar, a status icon, a
// bordered detail card, and a dark footer. Branding (logo, colors, legal
// copy) is our own — we render this, we don't proxy Intuit's.

import { buildInvoiceUrl } from '@/app/lib/invoiceLink';

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL || 'https://www.quickbooks-enterprises.com';
const BRAND_NAVY = '#00254a';
const BRAND_GREEN = '#2ca01c';

// Hosted (not data-URI) so Gmail and other clients that strip inline
// base64 images still render them — same technique as the header logo.
const SUCCESS_ICON_URL = `${BASE_URL}/email-success-check.svg`;
const ALERT_ICON_URL = `${BASE_URL}/email-alert.svg`;

const SUPPORT_MAILTO = 'mailto:billing@quickbooks-enterprises.com';
const SUPPORT_TEL = 'tel:+18888298848';

/** Every reminder sends as "Intuit QuickBooks", not "QuickBooks Enterprise" — that part is
 *  unconditional. Only the subject changes for payroll: payroll is positioned as an Intuit-run
 *  subscription, not a QuickBooks Enterprise licensing renewal, so its framing needs to match
 *  that. Detected from the free-text product/plan string (bulk spreadsheet cell or the manual
 *  Send Email tab's picked product), not a dedicated field — case-insensitive "payroll"
 *  substring match. */
export function getReminderEmailBranding(product?: string): { subject: string; from: string } {
  const isPayroll = /payroll/i.test(product || '');
  return {
    subject: isPayroll
      ? 'Take action to stop your payroll subscription from being cancelled'
      : 'Action needed: update your QuickBooks Enterprise payment method',
    from: 'Intuit QuickBooks <notifications@quickbooks-enterprises.com>',
  };
}

// Wraps a body fragment as a full HTML document. The color-scheme meta tags
// cover Apple Mail/Outlook.com, but Gmail's mobile apps ignore them and use
// their own heuristic instead: when Gmail auto-dark-modes a message it
// stamps `data-ogsc`/`data-ogsb` on the content, then repaints near-white
// backgrounds and near-black text to dark/light — while usually leaving
// strongly saturated brand colors (our navy/green) alone. The <style>
// block below targets Gmail's marker directly and forces our real colors
// back with !important, which is the standard workaround for this since
// inline styles/attributes alone can't be selectively overridden.
function wrapEmailDocument(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(title)}</title>
<style>
  [data-ogsc] [bgcolor="${BRAND_NAVY}"], [data-ogsc][bgcolor="${BRAND_NAVY}"] { background-color: ${BRAND_NAVY} !important; }
  [data-ogsc] [bgcolor="#F4F4EF"], [data-ogsc][bgcolor="#F4F4EF"] { background-color: #F4F4EF !important; }
  [data-ogsc] [bgcolor="#ffffff"], [data-ogsc][bgcolor="#ffffff"] { background-color: #ffffff !important; }
  [data-ogsc] [bgcolor="#EFF4F9"], [data-ogsc][bgcolor="#EFF4F9"] { background-color: #EFF4F9 !important; }
  [data-ogsc] [bgcolor="${BRAND_GREEN}"], [data-ogsc][bgcolor="${BRAND_GREEN}"] { background-color: ${BRAND_GREEN} !important; }
  [data-ogsc] [bgcolor="#21262A"], [data-ogsc][bgcolor="#21262A"] { background-color: #21262A !important; }
  [data-ogsc] [style*="background-color:#f4f5f8"], [data-ogsc][style*="background-color:#f4f5f8"] { background-color: #f4f5f8 !important; }
  [data-ogsc] [style*="background-color:#f4f4ef"], [data-ogsc][style*="background-color:#f4f4ef"] { background-color: #f4f4ef !important; }
  [data-ogsc] [style*="background-color:#ffffff"], [data-ogsc][style*="background-color:#ffffff"] { background-color: #ffffff !important; }
  [data-ogsc] [style*="background-color:${BRAND_NAVY}"], [data-ogsc][style*="background-color:${BRAND_NAVY}"] { background-color: ${BRAND_NAVY} !important; }
  [data-ogsc] [style*="color:#000000"], [data-ogsc][style*="color:#000000"] { color: #000000 !important; }
  [data-ogsc] [style*="color:#555555"], [data-ogsc][style*="color:#555555"] { color: #555555 !important; }
  [data-ogsc] body, body[data-ogsc] { background-color: #f4f5f8 !important; }
</style>
</head>
<body style="margin:0;padding:0;background-color:#f4f5f8">
${bodyHtml}
</body>
</html>`;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

function detailRow(label: string, value: string, first = false, labelWidth = 200) {
  return `
    <tr>
      <td style="${first ? '' : 'padding-top:6px;'}">
        <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">
          <tr>
            <td align="left" valign="top" width="${labelWidth}" style="font-family:Avenir,Arial,sans-serif;font-size:16px;font-weight:600;line-height:24px;text-align:left;color:#000000">
              ${label}
            </td>
            <td width="20" style="width:20px">&nbsp;</td>
            <td align="left" valign="top" style="font-family:Avenir,Arial,sans-serif;font-size:16px;font-weight:400;line-height:24px;text-align:left;color:#000000">
              ${value}
            </td>
          </tr>
        </table>
      </td>
    </tr>`;
}

function emailHeader(): string {
  const logoUrl = `${BASE_URL}/template-logo-image.png`;
  // White-wordmark/green-icon variant (724x241, ~3.0:1) made for dark
  // backgrounds — unlike quickbooks_logo.png (solid black, unreadable on
  // navy). Served as PNG, not WebP: several mail clients (including
  // Gmail's own image proxy) fail to decode WebP correctly and render
  // corrupted/garbled pixels instead of a clean image.
  return `
    <table border="0" cellpadding="0" cellspacing="0" width="100%" align="center" bgcolor="${BRAND_NAVY}" style="width:100%;max-width:660px;text-align:center;background-color:${BRAND_NAVY}">
      <tr>
        <td height="90" align="center" bgcolor="${BRAND_NAVY}" style="background-color:${BRAND_NAVY};height:90px">
          <table border="0" cellpadding="0" cellspacing="0" width="100%" align="center" bgcolor="${BRAND_NAVY}" style="width:100%;max-width:580px;margin:0 auto;background-color:${BRAND_NAVY}">
            <tr>
              <td align="center" valign="middle" bgcolor="${BRAND_NAVY}" style="text-align:center;padding:15px 20px;background-color:${BRAND_NAVY}">
                <img src="${logoUrl}" alt="QuickBooks Enterprise" width="540" style="display:block;margin:0 auto;border:0;width:100% !important;max-width:540px;height:auto">
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`;
}

function orderDetailsSection(companyName: string, orderId: string, planDetails?: string, variant: 'order' | 'refund' = 'order'): string {
  const heading = variant === 'refund' ? 'Refund details' : 'Order details';
  const billedToLabel = variant === 'refund' ? 'Refund to:' : 'Billed to:';
  const orderIdLabel = variant === 'refund' ? 'Refund ID:' : 'Order ID:';
  const itemsLabel = variant === 'refund' ? 'Items on this refund:' : 'Items on this order:';
  return `
    <table align="center" width="100%" border="0" cellpadding="0" cellspacing="0" style="width:100%;max-width:660px" bgcolor="#ffffff">
      <tr>
        <td>
          <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="width:100%;max-width:580px">
            <tr>
              <td valign="top" align="left" style="font-family:Avenir,Arial,sans-serif;text-align:left;font-size:26px;font-weight:600;padding-top:40px;padding-bottom:20px;color:#000000">
                ${heading}
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td>
          <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="width:100%;max-width:580px">
            <tr>
              <td align="left" valign="top" width="240" style="font-family:Avenir,Arial,sans-serif;text-align:left;font-size:16px;line-height:24px;font-weight:600;color:#000000">${billedToLabel}</td>
              <td width="20" style="width:20px">&nbsp;</td>
              <td valign="top" align="left" style="font-family:Avenir,Arial,sans-serif;text-align:left;font-size:16px;line-height:24px;font-weight:400;color:#000000">${escapeHtml(companyName)}</td>
            </tr>
            <tr>
              <td align="left" valign="top" width="240" style="font-family:Avenir,Arial,sans-serif;text-align:left;font-size:16px;line-height:24px;font-weight:600;padding-top:8px;color:#000000">${orderIdLabel}</td>
              <td width="20" style="width:20px">&nbsp;</td>
              <td align="left" valign="top" style="font-family:Avenir,Arial,sans-serif;text-align:left;font-size:16px;line-height:24px;font-weight:400;padding-top:8px;color:#000000">${escapeHtml(orderId)}</td>
            </tr>
            ${planDetails ? `
            <tr>
              <td align="left" valign="top" width="240" style="font-family:Avenir,Arial,sans-serif;text-align:left;font-size:16px;line-height:24px;font-weight:600;padding-top:8px;color:#000000">${itemsLabel}</td>
              <td width="20" style="width:20px">&nbsp;</td>
              <td align="left" valign="top" style="font-family:Avenir,Arial,sans-serif;text-align:left;font-size:16px;line-height:24px;font-weight:400;padding-top:8px;color:#000000">${escapeHtml(planDetails)}</td>
            </tr>` : ''}
          </table>
        </td>
      </tr>
      <tr>
        <td>
          <table align="center" bgcolor="#ffffff" width="100%" cellspacing="0" cellpadding="0" border="0" style="text-align:center;width:100%;max-width:580px;color:#000000;padding-top:40px">
            <tr>
              <td style="font-size:12px;line-height:16px;font-weight:400;font-family:Avenir,Arial,sans-serif;text-align:left;color:#555555" align="left">
                Intuit, QuickBooks, QuickBooks ProAdvisor and logo are registered trademarks of Intuit Inc. Used here with permission under the QuickBooks ProAdvisor Agreement. Terms and conditions, features, support, pricing, and service options are subject to change without notice.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`;
}

function supportBox(heading = 'Questions or concerns?'): string {
  return `
    <table bgcolor="#ffffff" border="0" cellpadding="0" cellspacing="0" width="100%" align="center" style="text-align:center;width:100%;max-width:660px;background-color:#ffffff">
      <tr>
        <td align="center" style="padding:40px 0px;text-align:center">
          <table bgcolor="#EFF4F9" width="100%" border="0" cellpadding="0" cellspacing="0" align="center" style="padding:38px 0px;width:100%;max-width:580px;border-radius:4px;text-align:center;margin:0 auto;border:1px solid #c3ced5">
            <tr>
              <td align="center">
                <table border="0" cellpadding="0" cellspacing="0" align="center" width="100%" style="width:100%;max-width:500px;margin:0 auto">
                  <tr>
                    <td style="color:${BRAND_GREEN};text-align:center;line-height:33px;padding:0 0 20px 0;font-size:26px;font-weight:600;font-family:Avenir,Arial,sans-serif">
                      ${heading}
                    </td>
                  </tr>
                  <tr>
                    <td align="center" style="text-align:center">
                      <table align="center" role="presentation" border="0" cellspacing="0" cellpadding="0" style="margin:0 auto;text-align:center">
                        <tr>
                          <td align="center" height="44" style="font-size:16px;color:${BRAND_GREEN};font-family:Avenir,Arial,sans-serif;border-radius:4px;border:2px solid ${BRAND_GREEN};text-decoration:none;height:44px;text-align:center">
                            <a href="${SUPPORT_TEL}" style="text-align:center;font-family:Avenir,Arial,sans-serif;color:${BRAND_GREEN};text-decoration:none;font-weight:600;font-size:16px;line-height:24px;display:block;margin:0 auto;padding:0 20px">
                              (888) 829-8848
                            </a>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`;
}

function emailFooter(toEmail: string): string {
  const year = new Date().getFullYear();
  return `
    <table bgcolor="#21262A" border="0" cellpadding="0" cellspacing="0" width="100%" align="center" style="text-align:center;background-color:#21262a;width:100%;max-width:660px">
      <tr>
        <td style="padding-top:40px">
          <table cellspacing="0" cellpadding="0" width="100%" align="center" style="margin:0 auto;width:100%;max-width:580px">
            <tr>
              <td style="color:#ffffff;text-align:left;font-size:12px;line-height:16px;font-weight:400;font-family:Avenir,Arial,sans-serif;padding-bottom:20px">
                This email was sent to ${escapeHtml(toEmail)} regarding your QuickBooks Enterprise order.
              </td>
            </tr>
            <tr>
              <td style="color:#ffffff;text-align:left;font-size:12px;line-height:16px;font-weight:400;font-family:Avenir,Arial,sans-serif;padding-bottom:20px">
                <a href="${BASE_URL}/terms" style="color:#ffffff;text-decoration:underline" target="_blank">Terms of Service</a>
                <br><br>
                &copy; ${year} QuickBooks Enterprise Services.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`;
}

export interface PaymentReceiptEmailData {
  customerName: string;
  toEmail: string;
  companyName?: string;
  orderId: string;
  paidAt: Date;
  amountUSD: number;
  paymentMethodLabel: string;
  planDetails?: string;
  licenseNumber?: string;
  productNumber?: string;
  /** Only meaningful for QuickBooks Enterprise editions — omit/undefined for other services so the row is hidden. */
  numUsers?: number;
  /** Contract term in years. Only meaningful for QuickBooks Enterprise editions — omit/undefined for other services so the row is hidden. */
  contractYears?: number;
  /** When this subscription will next be charged. Row is hidden when omitted — a one-time
   *  purchase has no due date. */
  dueDate?: Date;
}

export function renderPaymentReceiptEmailHtml(data: PaymentReceiptEmailData): string {
  const {
    customerName, companyName, orderId, paidAt, amountUSD, paymentMethodLabel, planDetails,
    licenseNumber, productNumber, numUsers, contractYears, dueDate,
  } = data;

  const name = escapeHtml(customerName || 'there');
  const dateStr = paidAt.toLocaleDateString('en-US', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const amountStr = `$${amountUSD.toFixed(2)}`;
  const dueDateStr = dueDate
    ? dueDate.toLocaleDateString('en-US', { day: '2-digit', month: '2-digit', year: 'numeric' })
    : '';
  // "View receipt" downloads this receipt as a PDF; falls back to mailing support if signing isn't configured.
  const receiptUrl = buildInvoiceUrl({ ...data, kind: 'receipt' }) || SUPPORT_MAILTO;

  return wrapEmailDocument('Payment success', `
<div style="margin:0;padding:0;font-family:Avenir,Arial,sans-serif;background-color:#f4f5f8">
  <div style="background-color:#f4f5f8;width:100%">

    ${emailHeader()}

    <table bgcolor="#F4F4EF" border="0" cellpadding="0" cellspacing="0" width="100%" align="center" style="background-color:#f4f4ef;text-align:center;width:100%;max-width:660px">
      <tr>
        <td align="center" style="text-align:center">
          <table width="100%" align="center" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:580px;text-align:center;margin:0 auto">
            <tr>
              <td align="center" style="text-align:center;padding-top:40px">
                <img alt="Payment successful" width="72" height="72" style="width:72px;height:72px;display:block;margin:0 auto;border:0" src="${SUCCESS_ICON_URL}">
              </td>
            </tr>
            <tr>
              <td align="center" style="font-family:Avenir,Arial,sans-serif;text-align:center;font-size:40px;font-weight:600;line-height:52px;padding-top:10px;color:#000000">
                Payment success
              </td>
            </tr>
            <tr>
              <td style="font-family:Avenir,Arial,sans-serif;font-size:20px;font-weight:400;line-height:28px;color:#000000;text-align:center;padding-top:12px">
                ${name}, thank you for your payment.
              </td>
            </tr>

            <tr>
              <td align="center" style="text-align:center;padding-top:40px;padding-bottom:40px">
                <table align="center" width="100%" style="width:100%;max-width:580px;border-radius:4px;background-color:#ffffff;border:1px solid #c3ced5;margin:0 auto;text-align:center">
                  <tr>
                    <td align="center" style="text-align:center;padding-top:36px;padding-bottom:38px">
                      <table align="center" border="0" cellspacing="0" cellpadding="0" width="100%" style="text-align:center;width:100%;max-width:500px;margin:0 auto">
                        ${detailRow('Invoice number:', orderId, true)}
                        ${detailRow('Invoice date:', dateStr)}
                        ${detailRow('Total:', amountStr)}
                        ${detailRow('Payment method:', escapeHtml(paymentMethodLabel))}
                        ${planDetails ? detailRow('Plan:', escapeHtml(planDetails)) : ''}
                        ${dueDateStr ? detailRow('Due date:', dueDateStr) : ''}
                        ${numUsers ? detailRow('Number of users:', String(numUsers)) : ''}
                        ${contractYears ? detailRow('Contract term:', `${contractYears} Year${contractYears === 1 ? '' : 's'}`) : ''}
                        ${licenseNumber ? detailRow('License number:', escapeHtml(licenseNumber)) : ''}
                        ${productNumber ? detailRow('Product number:', escapeHtml(productNumber)) : ''}
                      </table>

                      <table role="presentation" width="100%" align="center" border="0" cellpadding="0" cellspacing="0" style="width:100%;max-width:500px">
                        <tr>
                          <td style="padding-top:24px">
                            <table cellspacing="0" cellpadding="0" border="0" align="center">
                              <tr>
                                <td align="center" style="padding:12px 20px;background-color:${BRAND_NAVY};border-radius:4px">
                                  <a href="${receiptUrl}" style="color:#ffffff;text-decoration:none;font-size:16px;line-height:24px;font-weight:600;font-family:Avenir,Arial,sans-serif" target="_blank">
                                    View receipt
                                  </a>
                                </td>
                              </tr>
                            </table>
                          </td>
                        </tr>
                      </table>

                      <table align="center" border="0" cellspacing="0" cellpadding="0" width="100%" style="text-align:center;width:100%;max-width:500px;margin:0 auto">
                        <tr>
                          <td style="padding-top:14px">
                            <table width="100%" align="center" style="text-align:center;width:100%;margin:0 auto">
                              <tr>
                                <td align="center" style="font-family:Avenir,Arial,sans-serif;font-size:16px;line-height:24px;font-weight:400;text-align:center;color:#000000">
                                  Contact our support team if you have questions about this invoice or need a copy for your records.
                                </td>
                              </tr>
                            </table>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>

      <tr>
        <td align="center" style="padding-bottom:40px;text-align:center">
          <table width="100%" border="0" cellpadding="0" cellspacing="0" align="center" style="width:100%;max-width:580px;background-color:#ffffff;border-radius:4px;padding:16px">
            <tr>
              <td align="left" valign="top" width="24" style="padding-right:8px">
                <table role="presentation" width="24" height="24" cellpadding="0" cellspacing="0">
                  <tr>
                    <td align="center" valign="middle" width="24" height="24" bgcolor="${BRAND_GREEN}" style="background-color:${BRAND_GREEN};border-radius:50%;width:24px;height:24px;font-size:13px;color:#ffffff;line-height:24px">&#9733;</td>
                  </tr>
                </table>
              </td>
              <td align="left" style="color:#000000;font-size:14px;line-height:18px;font-weight:600;font-family:Avenir,Arial,sans-serif;text-align:left">
                Need more users, storage, or add-ons for your plan?
              </td>
            </tr>
            <tr>
              <td></td>
              <td align="left" style="color:#000000;font-size:14px;line-height:18px;font-weight:400;font-family:Avenir,Arial,sans-serif;padding-top:8px;text-align:left">
                Reach out any time and our team will help you scale your QuickBooks Enterprise plan as your business grows.
                <a href="${SUPPORT_MAILTO}" style="color:${BRAND_GREEN};text-decoration:none;font-size:14px;line-height:18px;font-weight:500;font-family:Avenir,Arial,sans-serif">Contact us</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>

    ${orderDetailsSection(companyName || customerName, orderId, planDetails)}
    ${supportBox()}
    ${emailFooter(data.toEmail)}

  </div>
</div>`);
}

export interface QueryEmailData {
  customerName?: string;
  toEmail: string;
  companyName?: string;
  /** Admin-typed subject line for this specific send. */
  subject: string;
  /** Admin-typed message body, shown as-is after the greeting. Plain text — line breaks
   *  become paragraph breaks, nothing else is interpreted, so an admin can't accidentally
   *  (or deliberately) inject markup into a transactional email. */
  bodyText: string;
}

/** Free-form message to a customer — own branding throughout, no NPS scoring, nothing
 *  copied from Intuit. The admin supplies the subject and body text for a specific send;
 *  this just wraps it in the same header/footer every other email here uses. */
export function renderQueryEmailHtml(data: QueryEmailData): string {
  const name = (data.customerName || '').trim();
  const greeting = name ? `Hi ${escapeHtml(name)},` : 'Hi,';

  const bodyParagraphs = data.bodyText
    .split(/\n{2,}/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para) => `
      <tr>
        <td style="font-family:Avenir,Arial,sans-serif;font-size:16px;line-height:24px;color:#000000;padding-bottom:16px;text-align:left;white-space:pre-line">
          ${escapeHtml(para)}
        </td>
      </tr>`)
    .join('');

  return wrapEmailDocument(data.subject || 'A message from QuickBooks Enterprise', `
<div style="margin:0;padding:0;font-family:Avenir,Arial,sans-serif;background-color:#f4f5f8">
  <div style="background-color:#f4f5f8;width:100%">

    ${emailHeader()}

    <table bgcolor="#ffffff" border="0" cellpadding="0" cellspacing="0" width="100%" align="center" style="width:100%;max-width:660px">
      <tr>
        <td>
          <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="width:100%;max-width:580px">
            <tr>
              <td style="font-family:Avenir,Arial,sans-serif;text-align:left;font-size:26px;font-weight:600;padding-top:40px;padding-bottom:16px;color:#000000">
                ${greeting}
              </td>
            </tr>
            ${bodyParagraphs}
            <tr><td style="padding-bottom:24px"></td></tr>
          </table>
        </td>
      </tr>
    </table>

    ${supportBox('Questions or concerns?')}
    ${emailFooter(data.toEmail)}

  </div>
</div>`);
}

export interface FeedbackEmailData {
  customerName?: string;
  toEmail: string;
  companyName?: string;
}

/** Feedback/NPS request — same house style as the other templates (own logo, own
 *  colors, own footer). Deliberately NOT a copy of Intuit's own "How did we do?"
 *  survey email (which was tried and rejected): this doesn't send as "QuickBooks
 *  Customer Success", doesn't reference a fabricated support case as if Intuit
 *  handled it, and doesn't carry Intuit's own copyright/legal-notice footer or their
 *  spoof@intuit.com abuse-report address. It asks for feedback as ourselves. */
export function renderFeedbackEmailHtml(data: FeedbackEmailData): string {
  const name = (data.customerName || '').trim();
  const greeting = name ? `Hi ${escapeHtml(name)},` : 'Hi,';
  const encode = (v?: string) => (v ? Buffer.from(v).toString('base64') : '');
  const emailParam = `&u=${encode(data.toEmail)}`;
  const nameParam = name ? `&n=${encode(name)}` : '';
  const companyParam = data.companyName ? `&co=${encode(data.companyName)}` : '';
  const scoreLink = (score: number) =>
    `${BASE_URL}/survey?score=${score}${emailParam}${nameParam}${companyParam}`;

  const scoreButtons = Array.from({ length: 11 }, (_, score) => `
    <td style="padding:0 3px 8px 0">
      <a href="${scoreLink(score)}" target="_blank" style="display:block;width:34px;height:34px;line-height:34px;text-align:center;background-color:${BRAND_GREEN};color:#ffffff;font-family:Avenir,Arial,sans-serif;font-size:14px;font-weight:600;text-decoration:none;border-radius:4px">${score}</a>
    </td>`).join('');

  return wrapEmailDocument('We would like your feedback', `
<div style="margin:0;padding:0;font-family:Avenir,Arial,sans-serif;background-color:#f4f5f8">
  <div style="background-color:#f4f5f8;width:100%">

    ${emailHeader()}

    <table bgcolor="#ffffff" border="0" cellpadding="0" cellspacing="0" width="100%" align="center" style="width:100%;max-width:660px">
      <tr>
        <td>
          <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="width:100%;max-width:580px">
            <tr>
              <td style="font-family:Avenir,Arial,sans-serif;text-align:left;font-size:26px;font-weight:600;padding-top:40px;padding-bottom:16px;color:#000000">
                ${greeting}
              </td>
            </tr>
            <tr>
              <td style="font-family:Avenir,Arial,sans-serif;font-size:16px;line-height:24px;color:#000000;padding-bottom:24px;text-align:left">
                Thank you for being a QuickBooks Enterprise customer${data.companyName ? ` at ${escapeHtml(data.companyName)}` : ''}. We'd like to hear about your recent experience with us — it only takes a moment.
              </td>
            </tr>
            <tr>
              <td align="center" style="padding-bottom:40px">
                <table align="center" width="100%" style="width:100%;max-width:580px;border-radius:4px;background-color:#ffffff;border:1px solid #c3ced5;text-align:left">
                  <tr>
                    <td style="padding:28px 24px 20px">
                      <table width="100%" border="0" cellpadding="0" cellspacing="0">
                        <tr>
                          <td style="font-family:Avenir,Arial,sans-serif;font-size:16px;font-weight:600;line-height:24px;color:#000000;padding-bottom:14px">
                            How likely are you to recommend us to a friend or colleague?
                          </td>
                        </tr>
                        <tr>
                          <td style="padding-bottom:8px">
                            <table width="100%" border="0" cellpadding="0" cellspacing="0">
                              <tr>
                                <td style="font-family:Avenir,Arial,sans-serif;font-size:12px;color:#555555">Not at all likely</td>
                                <td align="right" style="font-family:Avenir,Arial,sans-serif;font-size:12px;color:#555555">Extremely likely</td>
                              </tr>
                            </table>
                          </td>
                        </tr>
                        <tr>
                          <td>
                            <table border="0" cellpadding="0" cellspacing="0"><tr>${scoreButtons}</tr></table>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>

    ${supportBox('Questions or concerns?')}
    ${emailFooter(data.toEmail)}

  </div>
</div>`);
}

export interface RefundEmailData {
  customerName: string;
  toEmail: string;
  companyName?: string;
  orderId: string;
  refundedAt: Date;
  refundAmountUSD: number;
  paymentMethodLabel: string;
  planDetails?: string;
  /** Optional note on why the refund was issued — shown only when provided. */
  reason?: string;
}

export function renderRefundEmailHtml(data: RefundEmailData): string {
  const {
    customerName, companyName, orderId, refundedAt, refundAmountUSD, paymentMethodLabel, planDetails, reason,
  } = data;

  const name = escapeHtml(customerName || 'there');
  const dateStr = refundedAt.toLocaleDateString('en-US', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const amountStr = `$${refundAmountUSD.toFixed(2)}`;

  return wrapEmailDocument('Refund processed', `
<div style="margin:0;padding:0;font-family:Avenir,Arial,sans-serif;background-color:#f4f5f8">
  <div style="background-color:#f4f5f8;width:100%">

    ${emailHeader()}

    <table bgcolor="#F4F4EF" border="0" cellpadding="0" cellspacing="0" width="100%" align="center" style="background-color:#f4f4ef;text-align:center;width:100%;max-width:660px">
      <tr>
        <td align="center" style="text-align:center">
          <table width="100%" align="center" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:580px;text-align:center;margin:0 auto">
            <tr>
              <td align="center" style="text-align:center;padding-top:40px">
                <img alt="Refund processed" width="72" height="72" style="width:72px;height:72px;display:block;margin:0 auto;border:0" src="${SUCCESS_ICON_URL}">
              </td>
            </tr>
            <tr>
              <td align="center" style="font-family:Avenir,Arial,sans-serif;text-align:center;font-size:40px;font-weight:600;line-height:52px;padding-top:10px;color:#000000">
                Refund processed
              </td>
            </tr>
            <tr>
              <td style="font-family:Avenir,Arial,sans-serif;font-size:20px;font-weight:400;line-height:28px;color:#000000;text-align:center;padding-top:12px">
                ${name}, your refund has been processed.
              </td>
            </tr>

            <tr>
              <td align="center" style="text-align:center;padding-top:40px;padding-bottom:40px">
                <table align="center" width="100%" style="width:100%;max-width:580px;border-radius:4px;background-color:#ffffff;border:1px solid #c3ced5;margin:0 auto;text-align:center">
                  <tr>
                    <td align="center" style="text-align:center;padding-top:36px;padding-bottom:38px">
                      <table align="center" border="0" cellspacing="0" cellpadding="0" width="100%" style="text-align:center;width:100%;max-width:500px;margin:0 auto">
                        ${detailRow('Refund number:', escapeHtml(orderId), true)}
                        ${detailRow('Refund date:', dateStr)}
                        ${detailRow('Refund amount:', amountStr)}
                        ${detailRow('Refunded to:', escapeHtml(paymentMethodLabel))}
                        ${planDetails ? detailRow('Plan:', escapeHtml(planDetails)) : ''}
                        ${reason ? detailRow('Reason:', escapeHtml(reason)) : ''}
                      </table>

                      <table align="center" border="0" cellspacing="0" cellpadding="0" width="100%" style="text-align:center;width:100%;max-width:500px;margin:0 auto">
                        <tr>
                          <td style="padding-top:24px">
                            <table width="100%" align="center" style="text-align:center;width:100%;margin:0 auto">
                              <tr>
                                <td align="center" style="font-family:Avenir,Arial,sans-serif;font-size:16px;line-height:24px;font-weight:400;text-align:center;color:#000000">
                                  Refunds can take 5&ndash;10 business days to appear on your statement, depending on your bank. Contact our support team if you have questions.
                                </td>
                              </tr>
                            </table>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>

    ${orderDetailsSection(companyName || customerName, orderId, planDetails, 'refund')}
    ${supportBox()}
    ${emailFooter(data.toEmail)}

  </div>
</div>`);
}

export interface PaymentFailedEmailData {
  customerName: string;
  toEmail: string;
  companyName?: string;
  orderId: string;
  amountDueUSD: number;
  paymentMethodLabel: string;
  cancellationDate: Date;
  /** When this subscription is next charged. Shown as "Due date:" — the only date besides
   *  cancellation that a reminder needs; there is no separate "billing date" concept. */
  dueDate: Date;
  /** Product/subscription name, e.g. "QuickBooks Enterprise Silver Edition". Drives "Affected subscriptions:", and the "Plan:" row when billingCycle is not set. */
  planDetails?: string;
  /** Billing cadence, e.g. "Monthly". When set it takes over the "Plan:" row so planDetails is left to describe the subscription itself. Used by bulk sends. */
  billingCycle?: string;
  /** Only meaningful for QuickBooks Enterprise editions — omit/undefined for other services so the row is hidden. */
  numUsers?: number;
  /** Contract term in years. Only meaningful for QuickBooks Enterprise editions — omit/undefined for other services so the row is hidden. */
  contractYears?: number;
  /** Where the "Update payment method" button should send them. Defaults to the support mailto since there's no self-service billing portal. */
  updateUrl?: string;
}

export function renderPaymentFailedEmailHtml(data: PaymentFailedEmailData): string {
  const {
    customerName, companyName, amountDueUSD, paymentMethodLabel,
    cancellationDate, dueDate, planDetails, billingCycle, numUsers, contractYears, updateUrl,
  } = data;

  const name = escapeHtml(customerName || 'there');
  const amountStr = `$${amountDueUSD.toFixed(2)}`;
  const cancellationDateStr = cancellationDate.toLocaleDateString('en-US', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const dueDateStr = dueDate.toLocaleDateString('en-US', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const ctaUrl = updateUrl || SUPPORT_MAILTO;
  // Secondary CTA: downloads what is owed as an invoice PDF, for customers who need a document to
  // pay against rather than the checkout "Update now" opens. Null when signing isn't configured,
  // in which case the button is left out entirely rather than pointed at a dead link.
  const invoiceUrl = buildInvoiceUrl({
    kind: 'invoice',
    customerName, companyName, toEmail: data.toEmail, orderId: data.orderId,
    paidAt: new Date(), amountUSD: amountDueUSD, paymentMethodLabel,
    planDetails, billingCycle,
    numUsers, contractYears, dueDate, cancellationDate,
  });

  return wrapEmailDocument('Action needed on your payment', `
<div style="margin:0;padding:0;font-family:Avenir,Arial,sans-serif;background-color:#f4f5f8">
  <div style="background-color:#f4f5f8;width:100%">

    ${emailHeader()}

    <table bgcolor="#F4F4EF" border="0" cellpadding="0" cellspacing="0" width="100%" align="center" style="background-color:#f4f4ef;text-align:center;width:100%;max-width:660px">
      <tr>
        <td align="center" style="text-align:center">
          <table width="100%" align="center" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:580px;text-align:center;margin:0 auto">
            <tr>
              <td align="center" style="text-align:center;padding-top:40px">
                <img alt="Action needed" width="72" height="72" style="width:72px;height:72px;display:block;margin:0 auto;border:0" src="${ALERT_ICON_URL}">
              </td>
            </tr>
            <tr>
              <td align="center" style="font-family:Avenir,Arial,sans-serif;text-align:center;font-size:40px;font-weight:600;line-height:52px;padding-top:10px;color:#000000">
                Take action now
              </td>
            </tr>
            <tr>
              <td style="font-family:Avenir,Arial,sans-serif;font-size:20px;font-weight:400;line-height:28px;color:#000000;text-align:center;padding-top:12px">
                ${name}, please update your payment details today.
              </td>
            </tr>

            <tr>
              <td align="center" style="text-align:center;padding:40px 0px">
                <table align="center" width="100%" style="width:100%;max-width:580px;border-radius:4px;background-color:#ffffff;border:1px solid #c3ced5;margin:0 auto;text-align:center">
                  <tr>
                    <td align="center" style="text-align:center;padding-top:36px;padding-bottom:38px">
                      <table align="center" border="0" cellspacing="0" cellpadding="0" width="100%" style="text-align:center;width:100%;max-width:500px;margin:0 auto">
                        ${detailRow('Company name:', escapeHtml(companyName || customerName), true, 240)}
                        ${detailRow('Payment method:', escapeHtml(paymentMethodLabel), false, 240)}
                        ${billingCycle
                          ? detailRow('Plan:', escapeHtml(billingCycle), false, 240)
                          : planDetails ? detailRow('Plan:', escapeHtml(planDetails), false, 240) : ''}
                        ${numUsers ? detailRow('Number of users:', String(numUsers), false, 240) : ''}
                        ${contractYears ? detailRow('Contract term:', `${contractYears} Year${contractYears === 1 ? '' : 's'}`, false, 240) : ''}
                        ${detailRow('Amount due:', amountStr, false, 240)}
                        ${detailRow('Due date:', dueDateStr, false, 240)}
                        ${detailRow('Cancellation date:', cancellationDateStr, false, 240)}
                      </table>
                    </td>
                  </tr>
                </table>

                <table role="presentation" align="center" border="0" cellpadding="0" cellspacing="0" style="margin:0 auto">
                  <tr>
                    <td style="padding-top:16px">
                      <table cellspacing="0" cellpadding="0" border="0" align="center">
                        <tr>
                          <td align="center" style="padding:12px 20px;background-color:${BRAND_NAVY};border-radius:4px">
                            <a href="${ctaUrl}" style="color:#ffffff;text-decoration:none;font-size:16px;line-height:24px;font-weight:600;font-family:Avenir,Arial,sans-serif" target="_blank">
                              Update now
                            </a>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                  ${invoiceUrl ? `<tr>
                    <td align="center" style="padding-top:12px">
                      <table cellspacing="0" cellpadding="0" border="0" align="center">
                        <tr>
                          <td align="center" style="padding:11px 20px;background-color:#ffffff;border:1px solid ${BRAND_NAVY};border-radius:4px">
                            <a href="${invoiceUrl}" style="color:${BRAND_NAVY};text-decoration:none;font-size:16px;line-height:24px;font-weight:600;font-family:Avenir,Arial,sans-serif" target="_blank">
                              View invoice
                            </a>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>` : ''}
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>

    <table align="center" width="100%" border="0" cellpadding="0" cellspacing="0" style="width:100%;max-width:660px;background-color:#ffffff;border-collapse:collapse" bgcolor="#ffffff">
      <tr>
        <td align="center" style="padding-top:40px">
          <table align="center" width="100%" border="0" cellpadding="0" cellspacing="0" style="width:100%;max-width:580px">
            <tr>
              <td align="left" style="text-align:left;color:#000000;font-size:16px;line-height:24px;font-weight:400;font-family:Avenir,Arial,sans-serif">
                We&rsquo;ll try one more time to renew your subscription, so please update your payment info as soon as you can.
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td>
          <table align="center" width="100%" border="0" cellpadding="0" cellspacing="0" style="width:100%;max-width:660px" bgcolor="#ffffff">
            <tr>
              <td align="center" style="padding-top:40px">
                <table align="center" width="100%" border="0" cellpadding="0" cellspacing="0" style="width:100%;max-width:580px">
                  <tr>
                    <td align="left" style="font-family:Avenir,Arial,sans-serif;font-size:28px;line-height:36px;color:#000000;font-weight:600;padding-bottom:20px">
                      Account details
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td>
                <table align="center" width="100%" border="0" cellpadding="0" cellspacing="0" style="width:100%;max-width:580px">
                  <tr>
                    <td width="50%" valign="top" align="left" style="width:50%;color:#000000;font-size:16px;line-height:26px;font-weight:600;font-family:Avenir,Arial,sans-serif">
                      Affected subscriptions:
                    </td>
                    <td width="50%" valign="top" align="left" style="width:50%;color:#000000;font-size:16px;line-height:26px;font-weight:400;font-family:Avenir,Arial,sans-serif">
                      ${escapeHtml(planDetails || 'QuickBooks Enterprise')}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>

    ${supportBox('We&#39;re here to help')}
    ${emailFooter(data.toEmail)}

  </div>
</div>`);
}
