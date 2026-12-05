import { NextRequest, NextResponse } from 'next/server';
import { verifyInvoiceToken } from '@/app/lib/invoiceLink';
import { renderInvoicePdf } from '@/app/lib/invoicePdf';

/** Public on purpose — it backs the receipt email's "View receipt" button and the payment
 *  reminder's "View invoice" button — but the token is HMAC-signed, so only documents this server
 *  issued will render, and the token itself says which kind (see app/lib/invoiceLink.ts). */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params;
    const data = verifyInvoiceToken(token);
    if (!data) return new NextResponse('This download link is invalid.', { status: 404 });

    const pdf = await renderInvoicePdf(data);
    const prefix = data.kind === 'invoice' ? 'Invoice' : 'Receipt';
    const fileName = `${prefix}_${data.orderId.replace(/[^A-Za-z0-9_-]/g, '')}.pdf`;
    return new NextResponse(pdf as unknown as BodyInit, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    console.error('[Invoice PDF] Failed to render:', err);
    return new NextResponse('We could not generate this document right now.', { status: 500 });
  }
}
