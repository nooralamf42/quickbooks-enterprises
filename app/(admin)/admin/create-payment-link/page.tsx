"use client"

import { useAdmin } from '@/app/hooks/useAdmin'
import { useRouter } from 'next/navigation'
import NextLink from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { useQueryState, parseAsStringLiteral } from 'nuqs'
import toast from 'react-hot-toast'
import { jsPDF } from 'jspdf'
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib'
import { ShieldCheck, ShieldAlert, FileText, RefreshCw, Layers, Link as LinkIcon, AlertCircle, Copy, Check, CheckCircle, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Filter, Eye, X, Search, Mail, MailWarning, Users, Upload, Download, MessageSquare, Settings as SettingsIcon } from 'lucide-react'
import * as XLSX from 'xlsx'
import { SECURITY_PIN_MAX_DIGITS } from '@/app/lib/securityPin'

/** Single source of truth for date display across this dashboard — always zero-padded
 *  MM/DD/YYYY, matching what the actual emails render (see emailTemplates.ts). Accepts a
 *  Date, an ISO string like "2026-09-14" from a parsed spreadsheet cell, or a timestamp.
 *  Pass timeZone for anything tied to a specific business-hours display (consent logs use
 *  America/New_York); omit it for pure calendar dates like due/cancellation dates, where
 *  the value shouldn't shift based on viewer timezone. */
function formatDateMMDDYYYY(input: Date | string | number, timeZone?: string): string {
  // A bare "YYYY-MM-DD" (no time) parses as UTC midnight — in a viewer west of UTC that can
  // display as the previous day. Anchoring to UTC noon avoids that without affecting inputs
  // that already carry a real time component (full ISO timestamps, Date objects, etc.).
  const isBareIsoDate = typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input);
  const date = input instanceof Date ? input : new Date(isBareIsoDate ? `${input}T12:00:00` : input);
  if (isNaN(date.getTime())) return String(input);
  return date.toLocaleDateString('en-US', {
    month: '2-digit', day: '2-digit', year: 'numeric',
    ...(timeZone ? { timeZone } : {}),
  });
}

/** Turns a snake_case event name (link_opened, otp_verification_failed, ...) into a readable
 *  label (Link Opened, OTP Verification Failed, ...) for the Consent Logs timeline and the
 *  Email Log PDF's activity section — "otp" is a fixed acronym, every other word is title-cased. */
function formatEventLabel(event: string): string {
  return String(event)
    .split('_')
    .filter(Boolean)
    .map((word) => (word.toLowerCase() === 'otp' ? 'OTP' : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()))
    .join(' ');
}

/** A small pill-shaped on/off switch for the Settings tab — plain Tailwind (this project has no
 *  shadcn/ui or Radix installed), styled to the same standard: track + sliding thumb, green when
 *  on, with a loading pulse while a save is in flight. */
function Switch({ checked, onChange, disabled, loading }: { checked: boolean; onChange: (next: boolean) => void; disabled?: boolean; loading?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-60 ${checked ? 'bg-[#2ca01c]' : 'bg-zinc-300'} ${loading ? 'animate-pulse' : ''}`}
    >
      <span
        className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${checked ? 'translate-x-6' : 'translate-x-1'}`}
      />
    </button>
  );
}

/** Adds whole days to a 'YYYY-MM-DD' key and returns a 'YYYY-MM-DD' key (calendar math in UTC
 *  noon so DST shifts can't move the result by a day). */
function addDaysToDateKey(key: string, days: number): string {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Formats a date as 'YYYY-MM-DD' in the given IANA timezone. en-CA happens to format as
 *  YYYY-MM-DD, which is also exactly what `<input type="date">` needs for its value/max/min
 *  attributes, and what a plain string-range comparison against another such key needs. */
function formatDateKeyInTimeZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(date);
}

/** Today's date as 'YYYY-MM-DD' in the given IANA timezone — used as the `max` on date-range
 *  filters so an admin can't pick a future day. */
function getTodayDateString(timeZone: string): string {
  return formatDateKeyInTimeZone(new Date(), timeZone);
}

/** Inserts slashes as the admin types digits into a date filter field, capping at 8 digits
 *  (mmddyyyy) so the result never grows past "mm/dd/yyyy". */
function maskMmDdYyyyInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  const mm = digits.slice(0, 2);
  const dd = digits.slice(2, 4);
  const yyyy = digits.slice(4, 8);
  if (digits.length <= 2) return mm;
  if (digits.length <= 4) return `${mm}/${dd}`;
  return `${mm}/${dd}/${yyyy}`;
}

/** Parses a completed "mm/dd/yyyy" string into 'YYYY-MM-DD', or null if it's incomplete or
 *  not a real calendar date (Date silently rolls over an out-of-range day/month otherwise,
 *  e.g. "02/30/2026" would become March 2 without this check). */
function parseMmDdYyyy(display: string): string | null {
  const match = display.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return null;
  const [, mm, dd, yyyy] = match;
  const d = new Date(`${yyyy}-${mm}-${dd}T00:00:00Z`);
  if (isNaN(d.getTime()) || d.getUTCFullYear() !== Number(yyyy) || d.getUTCMonth() + 1 !== Number(mm) || d.getUTCDate() !== Number(dd)) {
    return null;
  }
  return `${yyyy}-${mm}-${dd}`;
}

/** The inverse of parseMmDdYyyy's output — 'YYYY-MM-DD' back to "mm/dd/yyyy" for display. */
function isoToMmDdYyyy(iso: string): string {
  if (!iso) return '';
  const [yyyy, mm, dd] = iso.split('-');
  return `${mm}/${dd}/${yyyy}`;
}

/** A date filter field that always displays and accepts mm/dd/yyyy, regardless of the
 *  viewer's OS/browser locale. Native `<input type="date">` renders in whatever format the
 *  OS regional settings specify (e.g. dd-mm-yyyy) — the `lang` attribute does not reliably
 *  override this in Chrome — which is exactly the mismatch this replaces. It also sidesteps
 *  native date inputs' browser-enforced minimum width, which was wider than intended and
 *  contributed to the filter row overflowing its container.
 *  Keeps its own display-text state while the admin is mid-typing, and only commits a
 *  complete, valid date up to the parent (clamped to `maxIso`) once it fully parses —
 *  partial input like "09/2" is shown but never fetched against. */
function DateFilterInput({ value, onChange, maxIso, className, required }: { value: string, onChange: (iso: string) => void, maxIso?: string, className?: string, required?: boolean }) {
  const [display, setDisplay] = useState(isoToMmDdYyyy(value));

  useEffect(() => {
    setDisplay(isoToMmDdYyyy(value));
  }, [value]);

  return (
    <input
      type="text"
      inputMode="numeric"
      placeholder="mm/dd/yyyy"
      value={display}
      onChange={(e) => {
        const masked = maskMmDdYyyyInput(e.target.value);
        setDisplay(masked);
        if (masked === '') {
          e.target.setCustomValidity('');
          onChange('');
          return;
        }
        const parsed = parseMmDdYyyy(masked);
        // When used as a required form field, a half-typed date must block submit instead of
        // silently leaving the previous value in place.
        if (required) e.target.setCustomValidity(parsed ? '' : 'Enter a full date as mm/dd/yyyy');
        if (parsed) onChange(maxIso && parsed > maxIso ? maxIso : parsed);
      }}
      required={required}
      className={className}
    />
  );
}

/** Delivery states reported by Resend. Anything red means the customer did not get the email. */
const DELIVERY_STATUS_STYLE: Record<string, string> = {
  delivered:  'bg-green-50 text-green-700 border-green-200',
  sent:       'bg-blue-50 text-blue-700 border-blue-200',
  accepted:   'bg-zinc-100 text-zinc-600 border-zinc-200',
  delayed:    'bg-amber-50 text-amber-700 border-amber-200',
  bounced:    'bg-red-50 text-red-700 border-red-200',
  complained: 'bg-red-50 text-red-700 border-red-200',
  rejected:   'bg-red-50 text-red-700 border-red-200',
  failed:     'bg-red-50 text-red-700 border-red-200',
}

const FAILURE_DELIVERY_STATUSES = new Set(['bounced', 'complained', 'rejected', 'failed'])

/** Postal appends "Recipient removed from suppression list" to nearly every successful send's
 *  detail text unconditionally (confirmed against its own worker logs — it fires even seconds
 *  apart with no bounce in between), not just when a row was genuinely removed. Stripped here
 *  since it reads as an alarming event but is really just Postal's own internal bookkeeping. */
function cleanDeliveryDetail(detail?: string): string {
  if (!detail) return ''
  return detail.replace(/\.?\s*Recipient (removed from|added to) suppression list[^.]*\.?/gi, '').trim()
}

/** Turns a provider's technical failure text (itWALK error codes, Postal SMTP messages) into
 *  a plain-English reason an admin can act on — "bounced" alone doesn't say whether the
 *  address is wrong, the domain is a typo, or the recipient's server is just refusing us.
 *  Matched on the raw detail, before cleanDeliveryDetail strips Postal's suppression note. */
function explainDeliveryFailure(status?: string, rawDetail?: string): string {
  const d = rawDetail || ''
  if (/is on the suppression list/i.test(d)) {
    return 'Skipped — this address failed repeatedly before, so it is on the block list.'
  }
  if (/6037|domain mx not found|no smtp servers were available|no hosts to try|nxdomain/i.test(d)) {
    return 'The domain has no mail server — the email address is most likely misspelled.'
  }
  if (/6006|recipient address is invalid|user unknown|no such user|does not exist|mailbox (not found|unavailable)|address rejected/i.test(d)) {
    return "This email address doesn't exist (invalid mailbox)."
  }
  if (/mailbox full|over quota|quota exceeded/i.test(d)) {
    return "The recipient's mailbox is full."
  }
  if (/spam|blacklist|blocklist|reputation|policy/i.test(d)) {
    return "Blocked by the recipient's mail server (spam or policy filter)."
  }
  if (/6012|permanent (smtp )?delivery error/i.test(d)) {
    return "The recipient's mail server permanently refused it — the address is probably invalid or blocked."
  }
  if (status === 'bounced' || status === 'failed') {
    return 'Permanently rejected — the address is most likely wrong (the provider gave no further detail).'
  }
  return ''
}

const PROVIDER_STYLE: Record<string, string> = {
  postal:     'bg-purple-50 text-purple-700 border-purple-200',
  msg91:      'bg-indigo-50 text-indigo-700 border-indigo-200',
  itwalk:     'bg-cyan-50 text-cyan-700 border-cyan-200', // historical rows only — provider removed 2026-10-15
  postmark:   'bg-orange-50 text-orange-700 border-orange-200',
  zeptomail:  'bg-teal-50 text-teal-700 border-teal-200',
  maileroo:   'bg-pink-50 text-pink-700 border-pink-200',
  mailersend: 'bg-lime-50 text-lime-700 border-lime-200',
  mailpace:   'bg-sky-50 text-sky-700 border-sky-200',
}

const DELIVERY_STATUS_HINT: Record<string, string> = {
  accepted:   'The provider accepted the message — this does NOT confirm delivery. A send can still fail after this point (rejected, bounced, or silently blocked) without ever changing this status, depending on the provider and whether its webhook is configured.',
  sent:       'Handed off to the receiving mail server.',
  delivered:  'The receiving server accepted it.',
  delayed:    'Temporarily deferred — the provider is still retrying.',
  bounced:    'Permanently rejected. The address is usually wrong.',
  complained: 'Marked as spam by the recipient.',
  rejected:   'The provider refused the send outright — it never left.',
  failed:     'Delivery failed.',
}

export default function QuickBooksPaymentLinkCreator() {
  const [users, setUsers] = useState(1)
  const [totalPrice, setTotalPrice] = useState('')
  const [selectedEdition, setSelectedEdition] = useState('silver')
  const [selectedYears, setSelectedYears] = useState(1)
  const [discountAmount, setDiscountAmount] = useState('')
  const [paymentLink, setPaymentLink] = useState('')
  const [selectedGateway, setSelectedGateway] = useState<'authorize' | 'online' | 'stripe' | 'antom' | 'shopify' | 'mor' | 'paydollar'>('authorize')
  
  // Navigation tabs state — kept in the URL (?tab=bulk) via nuqs so a reload, or sharing
  // the link, lands back on the same tab instead of always resetting to Payment Links.
  // history:'replace' so clicking between tabs doesn't spam the browser back button.
  const [activeTab, setActiveTab] = useQueryState(
    'tab',
    parseAsStringLiteral(['create', 'logs', 'email', 'sentEmails', 'bulk', 'settings'] as const)
      .withDefault('create')
      .withOptions({ history: 'replace', clearOnDefault: true })
  )

  // Which provider handles the single/manual "Send Email" tab right now. Bulk and
  // order-triggered sends follow the same toggle. MailerSend, MailPace, ZeptoMail, and
  // Maileroo were pulled after account-level blocks (code stays, not deleted). itWALK was
  // the default from 2026-09-02 until it stopped sending reliably — replaced 2026-10-15 by
  // MSG91 (approved templates, live account verified), with itWALK's code fully removed.
  // Also mirrored into ?provider= via nuqs purely for visibility in the URL.
  const [emailProvider, setEmailProvider] = useState<'postmark' | 'mailersend' | 'mailpace' | 'zeptomail' | 'maileroo' | 'msg91' | 'postal' | null>(null)
  const [isSwitchingProvider, setIsSwitchingProvider] = useState(false)
  const [, setProviderParam] = useQueryState(
    'provider',
    parseAsStringLiteral(['postmark', 'mailersend', 'mailpace', 'zeptomail', 'maileroo', 'msg91', 'postal'] as const).withOptions({ history: 'replace' })
  )

  useEffect(() => {
    const fetchProvider = async () => {
      try {
        const stored = localStorage.getItem('adminAuth')
        const passwordHash = stored ? JSON.parse(stored).passwordHash : ''
        const res = await fetch('/api/admin/email-provider', {
          headers: { Authorization: `Bearer ${passwordHash}` },
        })
        if (res.ok) {
          const data = await res.json()
          setEmailProvider(data.provider)
          setProviderParam(data.provider)
        }
      } catch {
        // Non-critical — the badge just won't show a value until this loads.
      }
    }
    fetchProvider()
  }, [])

  const switchEmailProvider = async (provider: 'msg91' | 'postal') => {
    if (provider === emailProvider || isSwitchingProvider) return
    setIsSwitchingProvider(true)
    try {
      const stored = localStorage.getItem('adminAuth')
      const passwordHash = stored ? JSON.parse(stored).passwordHash : ''
      const res = await fetch('/api/admin/email-provider', {
        method: 'POST',
        headers: { Authorization: `Bearer ${passwordHash}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to switch provider')
      setEmailProvider(provider)
      setProviderParam(provider)
      const label = provider === 'postal' ? 'Postal' : 'MSG91'
      toast.success(`Manual sends now going via ${label}`)
    } catch (err: any) {
      toast.error(err?.message || 'Failed to switch provider')
    } finally {
      setIsSwitchingProvider(false)
    }
  }

  // Admin kill switch for the /auth flow's email-OTP step — flip off if MSG91 misbehaves
  // (wallet runs dry, a throttle block catches a wave of real customers, an outage on their
  // end) without needing a redeploy. GET is public (the /auth page itself reads it unauthenticated,
  // same endpoint), only POST needs the admin password.
  const [otpStepEnabled, setOtpStepEnabled] = useState<boolean | null>(null)
  const [isTogglingOtp, setIsTogglingOtp] = useState(false)

  useEffect(() => {
    fetch('/api/otp-settings')
      .then((res) => res.json())
      .then((data) => setOtpStepEnabled(data.enabled !== false))
      .catch(() => {})
  }, [])

  const toggleOtpStep = async (enabled: boolean) => {
    if (enabled === otpStepEnabled || isTogglingOtp) return
    setIsTogglingOtp(true)
    try {
      const stored = localStorage.getItem('adminAuth')
      const passwordHash = stored ? JSON.parse(stored).passwordHash : ''
      const res = await fetch('/api/otp-settings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${passwordHash}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to update OTP setting')
      setOtpStepEnabled(enabled)
      toast.success(enabled ? 'OTP step re-enabled' : 'OTP step disabled — checkout now skips straight from password to order summary')
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update OTP setting')
    } finally {
      setIsTogglingOtp(false)
    }
  }

  // Bulk Email tab state
  const [bulkRows, setBulkRows] = useState<any[]>([])
  const [bulkFileName, setBulkFileName] = useState('')
  const [bulkParseErrors, setBulkParseErrors] = useState<string[]>([])
  const [bulkType, setBulkType] = useState<'failed' | 'success'>('failed')
  /** Which checkout the "Update now" link opens for every row in a reminder batch —
   *  Shopify Subscription was the only option bulk sends ever had; Stripe is offered
   *  alongside it, not in place of it, so existing workflows keep behaving the same. */
  const [bulkGateway, setBulkGateway] = useState<'shopifySubscription' | 'stripe'>('shopifySubscription')
  const [bulkIsSending, setBulkIsSending] = useState(false)
  const [bulkResult, setBulkResult] = useState<any>(null)
  const [isReconciling, setIsReconciling] = useState(false)
  const [bulkConfirming, setBulkConfirming] = useState(false)
  /** Most recent prior send per recipient, for the current bulkType — keyed by lowercased
   *  email. Lets the preview flag "this person was already sent a reminder 2 days ago"
   *  before the send happens, instead of an admin only finding out from a customer reply. */
  const [bulkSendHistory, setBulkSendHistory] = useState<Record<string, string>>({})
  const [isCheckingBulkHistory, setIsCheckingBulkHistory] = useState(false)
  const BULK_HISTORY_DANGER_MS = 7 * 24 * 60 * 60 * 1000
  /** On by default — the whole point of the Prior Send check is to stop accidental
   *  duplicates, so an admin has to actively opt out rather than opt in. */
  const [skipRecentDuplicates, setSkipRecentDuplicates] = useState(true)

  const isRecentDuplicate = (email: string): boolean => {
    const key = String(email || '').trim().toLowerCase()
    const sentAt = bulkSendHistory[key]
    if (!sentAt) return false
    const sentDate = new Date(sentAt)
    if (isNaN(sentDate.getTime())) return false
    return Date.now() - sentDate.getTime() < BULK_HISTORY_DANGER_MS
  }


  // Consent Logs state
  const [logs, setLogs] = useState<any[]>([])
  const [isLoadingLogs, setIsLoadingLogs] = useState(false)
  const [isSimulating, setIsSimulating] = useState(false)
  const [copiedLink, setCopiedLink] = useState(false)

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1)
  const [filterMode, setFilterMode] = useState<'All' | 'Test'>('All')
  const [selectedLog, setSelectedLog] = useState<any>(null)
  
  // Advanced Filters
  const [advGateway, setAdvGateway] = useState('All')
  const [advStatus, setAdvStatus] = useState('All')
  const [advAmount, setAdvAmount] = useState('All')
  const [searchQuery, setSearchQuery] = useState('')
  const [advDateFrom, setAdvDateFrom] = useState('') // 'YYYY-MM-DD' or ''
  const [advDateTo, setAdvDateTo] = useState('') // 'YYYY-MM-DD' or ''
  const [logsPerPage, setLogsPerPage] = useState(5)

  // Send Email tab state
  const [emailType, setEmailType] = useState<'success' | 'failed' | 'refund' | 'survey' | 'query'>('success')
  const [emailForm, setEmailForm] = useState({
    toEmail: '',
    customerName: '',
    companyName: '',
    orderId: '',
    planDetails: '',
    paymentMethodLabel: '',
    licenseNumber: '',
    productNumber: '',
    securityPin: '',
    amountUSD: '',
    paidAt: getTodayDateString('America/New_York'),
    amountDueUSD: '',
    // Reminder defaults: due today, cancellation a week after the due date. Dates are US
    // Eastern like everywhere else on this dashboard.
    cancellationDate: addDaysToDateKey(getTodayDateString('America/New_York'), 7),
    dueDate: getTodayDateString('America/New_York'),
    // Receipt's optional "Due date" (next billing) — the typical subscription cycle, a month out.
    receiptDueDate: addDaysToDateKey(getTodayDateString('America/New_York'), 30),
    refundAmountUSD: '',
    refundedAt: getTodayDateString('America/New_York'),
    refundReason: '',
    // "Query" tab — a free-form message, admin-written subject + body, no NPS scoring.
    queryTitle: '',
    queryBody: '',
  })
  const [isSendingCustomEmail, setIsSendingCustomEmail] = useState(false)
  const [reminderGateway, setReminderGateway] = useState<'' | 'authorize' | 'stripe' | 'shopify' | 'shopifySubscription' | 'paydollar'>('')
  const [emailSubscriptionTier, setEmailSubscriptionTier] = useState('49.87')
  const EMAIL_SUBSCRIPTION_TIERS = ['49.87', '98.78', '149.10', '198.70', '298.00', '349.89']
  const [planDetailsIsCustom, setPlanDetailsIsCustom] = useState(false)
  /** Same prior-send check as the bulk tab, but for one recipient — caught before the send,
   *  not just visible after in Sent Emails. Keyed off toEmail + emailType so it re-checks
   *  when either changes. */
  const [singleSendPrior, setSingleSendPrior] = useState<{ label: string; isRecent: boolean } | null>(null)
  const [isCheckingSingleHistory, setIsCheckingSingleHistory] = useState(false)
  const [singleDuplicateConfirming, setSingleDuplicateConfirming] = useState(false)
  /** Domain-level MX check for the single-recipient form — flags an address like
   *  "ap@pchtechnoloies.com" (a typo, zero mail servers) before the admin even clicks Send,
   *  instead of finding out minutes later from a provider bounce. */
  const [singleEmailDomainInvalid, setSingleEmailDomainInvalid] = useState<string | null>(null)

  // Sent Emails history (emailLogs collection). Paginated server-side — at a few hundred
  // sends a day the table would otherwise only ever show the newest fraction of one day.
  const [emailLogsList, setEmailLogsList] = useState<any[]>([])
  const [emailLogsTotal, setEmailLogsTotal] = useState(0)
  const [isLoadingEmailLogs, setIsLoadingEmailLogs] = useState(false)
  const [selectedEmailLog, setSelectedEmailLog] = useState<any>(null)
  /** Click-to-open detail for a delivery status badge. Fixed-positioned from the click's own
   *  coordinates because the table sits in an overflow-x-auto wrapper that would clip an
   *  absolutely-positioned popover. */
  const [statusPopover, setStatusPopover] = useState<{ entry: any; top: number; left: number } | null>(null)
  const [emailLogsPage, setEmailLogsPage] = useState(1)
  const [emailLogsSearch, setEmailLogsSearch] = useState('')
  const [emailLogsTrigger, setEmailLogsTrigger] = useState('') // '' = all triggers
  const [emailLogsType, setEmailLogsType] = useState('') // '' = all email types
  const [emailLogsDateFrom, setEmailLogsDateFrom] = useState('') // 'YYYY-MM-DD' or ''
  const [emailLogsDateTo, setEmailLogsDateTo] = useState('') // 'YYYY-MM-DD' or ''
  const [emailLogsPerPage, setEmailLogsPerPage] = useState(20)

  const editions = [
    { name: 'Silver', value: 'silver' },
    { name: 'Gold', value: 'gold' },
    { name: 'Platinum', value: 'platinum' },
    { name: 'Diamond', value: 'diamond' },
    { name: 'FSP', value: 'fsp' }
  ]

  const customProducts = [
    { name: 'Strategic Mobile Consulting', value: 'a' },
    { name: 'Mobile Application Porting', value: 'b' },
    { name: 'Technology Outsourcing', value: 'c' },
    { name: 'UI/UX Design', value: 'd' },
    { name: 'Ecommerce App Development', value: 'e' },
    { name: 'Startup app development', value: 'f' },
    { name: 'Custom CRM Development', value: 'g' },
    { name: 'SaaS App Development', value: 'h' },
    { name: 'Offshore Development Center', value: 'i' },
    { name: 'Product Engineering Services', value: 'j' },
    { name: 'IT Staff Augmentation', value: 'k' },
    { name: 'Dedicated Development Team', value: 'l' },
    { name: 'QuickBooks Payroll (Monthly Subscription)', value: 'm' },
    { name: 'Outstanding Balance Payment', value: 'n' }
  ]

  // Unified product selection — drives both the "Plan / Product Details"
  // email text AND the "Update now" checkout link, exactly like the
  // Payment Links tab's selectedEdition/users/years combo.
  const [emailProductCode, setEmailProductCode] = useState('silver')
  const [emailUsers, setEmailUsers] = useState(1)
  const [emailYears, setEmailYears] = useState(1)
  const isEmailProductQbEdition = ['silver', 'gold', 'platinum', 'diamond', 'fsp'].includes(emailProductCode)

  const emailProductDisplayName = (() => {
    if (isEmailProductQbEdition) {
      const e = editions.find(ed => ed.value === emailProductCode)
      return `QuickBooks Enterprise ${e?.name || 'Silver'} Edition`
    }
    return customProducts.find(p => p.value === emailProductCode)?.name || ''
  })()

  const updateEmailForm = (field: string, value: string) => {
    setEmailForm(prev => ({ ...prev, [field]: value }))
  }

  // Keep the email's displayed "Plan / Product Details" text in sync with
  // the selected product, unless the admin has switched to custom text.
  useEffect(() => {
    if (!planDetailsIsCustom) {
      updateEmailForm('planDetails', emailProductDisplayName)
    }
  }, [emailProductCode, planDetailsIsCustom, emailProductDisplayName])

  // Shopify Subscription only offers the fixed Payroll tiers — lock the
  // product to PAYROLL and the amount to the selected tier so the link
  // always points at a real, working subscription checkout.
  useEffect(() => {
    if (reminderGateway === 'shopifySubscription') {
      setEmailProductCode('m')
      setPlanDetailsIsCustom(false)
      updateEmailForm('amountDueUSD', emailSubscriptionTier)
    }
  }, [reminderGateway, emailSubscriptionTier])

  // Builds the same encoded link the Payment Links tab produces — the QB
  // edition format (needs users/years) or the plain service-code format —
  // so "Update now" opens a real, working checkout for this exact amount,
  // product, and gateway.
  const buildUpdateLink = (amountUSD: number, gateway: 'authorize' | 'stripe' | 'shopify' | 'shopifySubscription' | 'paydollar') => {
    const gatewayFlag = gateway === 'authorize' ? 'GA' : gateway === 'stripe' ? 'GT' : gateway === 'shopifySubscription' ? 'GSHS' : gateway === 'paydollar' ? 'GPD' : 'GSH'
    const tStr = Math.round(amountUSD * 100).toString(36)

    let paymentString: string
    if (isEmailProductQbEdition) {
      const editionMap: Record<string, string> = { silver: 'S', gold: 'G', platinum: 'P', diamond: 'D', fsp: 'F' }
      const shortEdition = editionMap[emailProductCode] || 'S'
      const uStr = emailUsers.toString(36)
      const yStr = emailYears.toString(36)
      paymentString = `${uStr}${shortEdition}${yStr}K0M${tStr}${gatewayFlag}`
    } else {
      paymentString = `S${emailProductCode}K0M${tStr}${gatewayFlag}`
    }

    const isLocalhost = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    const base = isLocalhost ? window.location.origin : (process.env.NEXT_PUBLIC_BASE_URL || window.location.origin)
    return `${base}/invoice/${paymentString}`
  }

  const PRODUCT_MATCH_STOPWORDS = new Set(['and', 'the', 'for', 'with', 'app', 'apps'])

  /** Bulk rows carry their product as free text from the spreadsheet rather than a picked
   *  code, so the edition/service has to be recovered from that text before the link can be
   *  encoded. Custom products are matched by their significant keywords ("Intuit Payroll"
   *  must resolve to "QuickBooks Payroll (Monthly Subscription)"), not by requiring the
   *  full catalog name to appear verbatim in a short spreadsheet cell — real-world product
   *  text is almost never that literal. Most matched keywords wins; ties go to the longer
   *  (more specific) catalog name. */
  const productCodeFromText = (text: string): string | null => {
    const t = (text || '').toLowerCase()
    if (!t.trim()) return null
    const edition = editions.find(e => t.includes(e.value))
    if (edition) return edition.value
    const matches = customProducts
      .map((p) => {
        const words = p.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !PRODUCT_MATCH_STOPWORDS.has(w))
        const hits = words.filter((w) => t.includes(w)).length
        return { p, hits }
      })
      .filter((m) => m.hits > 0)
      .sort((a, b) => b.hits - a.hits || b.p.name.length - a.p.name.length)
    return matches[0]?.p.value ?? null
  }

  /** The Send Email tab's buildUpdateLink, but driven by one spreadsheet row instead of the
   *  form state — same encoding, so "Update now" opens the identical dynamic checkout for
   *  that row's exact amount and product, on whichever gateway the batch is set to. */
  const buildBulkUpdateLink = (amountUSD: number, product: string): string | null => {
    const code = productCodeFromText(product)
    if (!code) return null

    const gatewayFlag = bulkGateway === 'stripe' ? 'GT' : 'GSHS'
    const tStr = Math.round(amountUSD * 100).toString(36)
    const isQbEdition = editions.some(e => e.value === code)

    let paymentString: string
    if (isQbEdition) {
      const editionMap: Record<string, string> = { silver: 'S', gold: 'G', platinum: 'P', diamond: 'D', fsp: 'F' }
      // Bulk rows carry no user count or term — the spec dropped both columns — so the
      // link encodes 1/1. Only the amount drives what the customer is charged.
      paymentString = `1${editionMap[code]}1K0M${tStr}${gatewayFlag}`
    } else {
      paymentString = `S${code}K0M${tStr}${gatewayFlag}`
    }

    const isLocalhost = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    const base = isLocalhost ? window.location.origin : (process.env.NEXT_PUBLIC_BASE_URL || window.location.origin)
    return `${base}/invoice/${paymentString}`
  }

  /** Rows the API will actually send. Mirrors validate() in app/api/admin/bulk-email/route.ts
   *  so the button never promises more sends than the server will make. For reminder ("failed")
   *  sends, a row whose product text doesn't resolve to a checkout gateway is also excluded —
   *  without a real updateUrl, emailTemplates.ts falls back to a bare mailto: CTA and the
   *  "Update now" button just opens a reply instead of a real checkout. Rows with a same-type
   *  send inside the last 7 days are excluded too, when skipRecentDuplicates is on. */
  const bulkValidCount = useMemo(() => bulkRows.filter((r) => {
    if (!r.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(r.email).trim())) return false
    const amt = Number(r.amountDueUSD)
    if (r.amountDueUSD === undefined || r.amountDueUSD === '' || isNaN(amt) || amt < 0) return false
    if (!r.dueDate || isNaN(new Date(r.dueDate).getTime())) return false
    if (!r.cancellationDate || isNaN(new Date(r.cancellationDate).getTime())) return false
    if (!r.product || !String(r.product).trim()) return false
    if (bulkType === 'failed' && !buildBulkUpdateLink(amt, r.product)) return false
    if (skipRecentDuplicates && isRecentDuplicate(r.email)) return false
    return true
  }).length, [bulkRows, bulkType, bulkGateway, skipRecentDuplicates, bulkSendHistory])

  /** Debounced prior-send check for the single-recipient form — re-runs whenever the
   *  recipient or email type changes, same 7-day danger window as the bulk tab. */
  useEffect(() => {
    setSingleDuplicateConfirming(false)
    const email = emailForm.toEmail.trim()
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setSingleSendPrior(null)
      return
    }

    const handle = setTimeout(async () => {
      setIsCheckingSingleHistory(true)
      try {
        const stored = localStorage.getItem('adminAuth')
        const passwordHash = stored ? JSON.parse(stored).passwordHash : ''
        const res = await fetch('/api/admin/bulk-email-history', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${passwordHash}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ emails: [email], type: emailType === 'success' ? 'receipt' : emailType === 'refund' ? 'refund' : 'reminder' }),
        })
        const data = await res.json()
        const sentAt = res.ok ? data.history?.[email.toLowerCase()] : undefined
        if (!sentAt) { setSingleSendPrior(null); return }
        const sentDate = new Date(sentAt)
        if (isNaN(sentDate.getTime())) { setSingleSendPrior(null); return }
        const isRecent = Date.now() - sentDate.getTime() < BULK_HISTORY_DANGER_MS
        const label = formatDateMMDDYYYY(sentDate) + ', ' + sentDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
        setSingleSendPrior({ label, isRecent })
      } catch {
        setSingleSendPrior(null)
      } finally {
        setIsCheckingSingleHistory(false)
      }
    }, 500)

    return () => clearTimeout(handle)
  }, [emailForm.toEmail, emailType])

  /** Debounced MX check for the single-recipient form — same DNS check sendEmail() itself
   *  runs, just surfaced here before the admin clicks Send rather than after. */
  useEffect(() => {
    const email = emailForm.toEmail.trim()
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setSingleEmailDomainInvalid(null)
      return
    }

    const handle = setTimeout(async () => {
      try {
        const stored = localStorage.getItem('adminAuth')
        const passwordHash = stored ? JSON.parse(stored).passwordHash : ''
        const res = await fetch(`/api/admin/check-email-domain?email=${encodeURIComponent(email)}`, {
          headers: { 'Authorization': `Bearer ${passwordHash}` },
        })
        const data = await res.json()
        setSingleEmailDomainInvalid(res.ok && data.valid === false ? (data.reason || 'This domain cannot receive email') : null)
      } catch {
        setSingleEmailDomainInvalid(null)
      }
    }, 500)

    return () => clearTimeout(handle)
  }, [emailForm.toEmail])

  const sendCustomEmail = async (e: React.FormEvent) => {
    e.preventDefault()
    // A recent duplicate needs an explicit second click — the submit button is swapped
    // for a "send it again anyway?" confirmation instead of sending straight through.
    if (singleSendPrior?.isRecent && !singleDuplicateConfirming) {
      setSingleDuplicateConfirming(true)
      return
    }
    setIsSendingCustomEmail(true)
    try {
      const stored = localStorage.getItem('adminAuth')
      let passwordHash = ''
      if (stored) {
        passwordHash = JSON.parse(stored).passwordHash
      }

      const payload: any = {
        type: emailType,
        toEmail: emailForm.toEmail,
        customerName: emailForm.customerName,
        companyName: emailForm.companyName,
        orderId: emailForm.orderId,
        planDetails: emailForm.planDetails,
        paymentMethodLabel: emailForm.paymentMethodLabel,
      }

      if (isEmailProductQbEdition) {
        payload.numUsers = emailUsers
        payload.contractYears = emailYears
      }

      if (emailType === 'success') {
        payload.amountUSD = emailForm.amountUSD
        payload.paidAt = emailForm.paidAt
        payload.licenseNumber = emailForm.licenseNumber
        payload.productNumber = emailForm.productNumber
        payload.securityPin = emailForm.securityPin
        payload.dueDate = emailForm.receiptDueDate
      } else if (emailType === 'refund') {
        payload.refundAmountUSD = emailForm.refundAmountUSD
        payload.refundedAt = emailForm.refundedAt
        payload.reason = emailForm.refundReason
      } else if (emailType === 'failed') {
        payload.amountDueUSD = emailForm.amountDueUSD
        payload.cancellationDate = emailForm.cancellationDate
        payload.dueDate = emailForm.dueDate
        if (reminderGateway && emailForm.amountDueUSD) {
          payload.updateUrl = buildUpdateLink(Number(emailForm.amountDueUSD), reminderGateway)
        }
      } else if (emailType === 'query') {
        payload.subject = emailForm.queryTitle
        payload.bodyText = emailForm.queryBody
        // Query emails have no product picker — don't send the hidden Product state (defaults to Silver).
        delete payload.planDetails
        delete payload.numUsers
        delete payload.contractYears
      }

      const response = await fetch('/api/admin/send-custom-email', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${passwordHash}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      })

      const data = await response.json()
      if (!response.ok) {
        throw new Error(data.error || 'Send failed')
      }

      toast.success(emailType === 'success' ? 'Receipt email sent!' : emailType === 'refund' ? 'Refund email sent!' : emailType === 'survey' ? 'Survey email sent!' : emailType === 'query' ? 'Message sent!' : 'Payment reminder sent!')
      setSingleDuplicateConfirming(false)
      fetchEmailLogs()
    } catch (error: any) {
      console.error(error)
      toast.error(error.message || 'Failed to send email')
    } finally {
      setIsSendingCustomEmail(false)
    }
  }

  const router = useRouter()
  const { admin, setAdmin } = useAdmin()

  // On a hard reload, the `admin` atom resets to false (it's in-memory, not persisted) —
  // without this, every reload bounced through /admin, whose own login-check redirects
  // back with a hardcoded '/admin/create-payment-link' with no query string at all. That
  // silently wiped ?tab= (and ?provider=) on every reload regardless of nuqs, since the
  // page never got to keep its URL — it was navigated away and back. Checking the same
  // stored auth here instead means a valid session re-authenticates in place, so the URL
  // (and the tab it points to) never changes.
  useEffect(() => {
    if (admin) return
    try {
      const stored = localStorage.getItem('adminAuth')
      if (stored) {
        const parsed = JSON.parse(stored)
        const encoded = process.env.NEXT_PUBLIC_ENCODED_ADMIN_PASSWORD
        if (parsed.expires > new Date().getTime() && parsed.passwordHash && encoded && atob(parsed.passwordHash) === atob(encoded)) {
          setAdmin(true)
          return
        }
        localStorage.removeItem('adminAuth')
      }
    } catch {
      // Falls through to the redirect below.
    }
    router.push('/admin')
  }, [router, admin, setAdmin])

  useEffect(() => {
    setPaymentLink('')
    setCopiedLink(false)
  }, [users, totalPrice, selectedEdition, selectedYears, discountAmount])

  // New date-range/page-size filters should start from page 1 — the old page number may no
  // longer contain any rows once the filter narrows (or the page size changes) the result set.
  useEffect(() => {
    setCurrentPage(1)
  }, [advDateFrom, advDateTo, logsPerPage])

  const fetchLogs = async () => {
    setIsLoadingLogs(true)
    try {
      const stored = localStorage.getItem('adminAuth')
      let passwordHash = ''
      if (stored) {
        passwordHash = JSON.parse(stored).passwordHash
      }
      
      const response = await fetch('/api/admin/consent-logs?includeEvents=true', {
        headers: {
          'Authorization': `Bearer ${passwordHash}`,
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0'
        },
        cache: 'no-store'
      })
      
      if (!response.ok) {
        throw new Error('Failed to fetch consent logs')
      }
      
      const data = await response.json()
      setLogs(data.logs || [])
    } catch (error: any) {
      console.error(error)
      toast.error(error.message || 'Failed to load logs')
    } finally {
      setIsLoadingLogs(false)
    }
  }

  useEffect(() => {
    if (activeTab === 'logs') {
      fetchLogs()
    }
  }, [activeTab])

  /** page: pass explicitly to jump straight to a page (e.g. resetting to 1 after a new
   *  search) without waiting on the emailLogsPage state to catch up first. */
  const fetchEmailLogs = async (page?: number) => {
    const targetPage = page ?? emailLogsPage
    setIsLoadingEmailLogs(true)
    try {
      const stored = localStorage.getItem('adminAuth')
      let passwordHash = ''
      if (stored) {
        passwordHash = JSON.parse(stored).passwordHash
      }

      const params = new URLSearchParams({ page: String(targetPage), limit: String(emailLogsPerPage) })
      if (emailLogsSearch.trim()) params.set('q', emailLogsSearch.trim())
      if (emailLogsTrigger) params.set('trigger', emailLogsTrigger)
      if (emailLogsType) params.set('type', emailLogsType)
      if (emailLogsDateFrom) params.set('dateFrom', emailLogsDateFrom)
      if (emailLogsDateTo) params.set('dateTo', emailLogsDateTo)

      const response = await fetch(`/api/admin/email-logs?${params}`, {
        headers: {
          'Authorization': `Bearer ${passwordHash}`,
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0'
        },
        cache: 'no-store'
      })

      if (!response.ok) {
        throw new Error('Failed to fetch email logs')
      }

      const data = await response.json()
      setEmailLogsList(data.logs || [])
      setEmailLogsTotal(data.total ?? 0)
      setEmailLogsPage(targetPage)
    } catch (error: any) {
      console.error(error)
      toast.error(error.message || 'Failed to load sent emails')
    } finally {
      setIsLoadingEmailLogs(false)
    }
  }

  useEffect(() => {
    if (activeTab === 'sentEmails') {
      fetchEmailLogs(1)
    }
  }, [activeTab])

  // Debounced so every keystroke doesn't fire a request — 400ms is short enough to feel
  // live without hammering the API while the admin is still typing an address.
  useEffect(() => {
    if (activeTab !== 'sentEmails') return
    const t = setTimeout(() => fetchEmailLogs(1), 400)
    return () => clearTimeout(t)
  }, [emailLogsSearch])

  // Trigger and type filters need no debounce — they're selects, not free text.
  useEffect(() => {
    if (activeTab === 'sentEmails') fetchEmailLogs(1)
  }, [emailLogsTrigger, emailLogsType])

  // Date range needs no debounce either — discrete date-picker input, not free text.
  useEffect(() => {
    if (activeTab === 'sentEmails') fetchEmailLogs(1)
  }, [emailLogsDateFrom, emailLogsDateTo])

  // Changing page size makes the current page number potentially meaningless, so jump
  // back to page 1 rather than trying to preserve scroll position across a resize.
  useEffect(() => {
    if (activeTab === 'sentEmails') fetchEmailLogs(1)
  }, [emailLogsPerPage])

  const handleSimulatePayment = async () => {
    setIsSimulating(true)
    try {
      const stored = localStorage.getItem('adminAuth')
      let passwordHash = ''
      if (stored) {
        passwordHash = JSON.parse(stored).passwordHash
      }

      const response = await fetch('/api/admin/simulate-payment', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${passwordHash}`,
          'Content-Type': 'application/json'
        }
      })

      if (!response.ok) {
        throw new Error('Simulation failed')
      }

      toast.success('Simulated successful B2B payment!')
      fetchLogs()
    } catch (error: any) {
      console.error(error)
      toast.error(error.message || 'Simulation failed')
    } finally {
      setIsSimulating(false)
    }
  }
  const deleteTestLogs = async () => {
    try {
      const stored = localStorage.getItem('adminAuth')
      let passwordHash = ''
      if (stored) {
        passwordHash = JSON.parse(stored).passwordHash
      }

      const response = await fetch('/api/admin/delete-test-logs', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${passwordHash}`,
          'Content-Type': 'application/json'
        }
      })

      if (!response.ok) {
        throw new Error('Deletion failed')
      }

      toast.success('Test logs deleted successfully!')
      fetchLogs()
      setSelectedLog(null)
    } catch (error: any) {
      console.error(error)
      toast.error(error.message || 'Deletion failed')
    }
  }

  const [sendingEmailId, setSendingEmailId] = useState<string | null>(null)

  const sendOrderEmail = async (id: string, type: 'success' | 'failed') => {
    setSendingEmailId(id + type)
    try {
      const stored = localStorage.getItem('adminAuth')
      let passwordHash = ''
      if (stored) {
        passwordHash = JSON.parse(stored).passwordHash
      }

      const response = await fetch('/api/admin/send-order-email', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${passwordHash}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ id, type })
      })

      const data = await response.json()
      if (!response.ok) {
        throw new Error(data.error || 'Send failed')
      }

      toast.success(type === 'success' ? 'Receipt email sent!' : 'Payment reminder sent!')
    } catch (error: any) {
      console.error(error)
      toast.error(error.message || 'Failed to send email')
    } finally {
      setSendingEmailId(null)
    }
  }

  const markLogAsPaid = async (id: string) => {
    try {
      const stored = localStorage.getItem('adminAuth')
      let passwordHash = ''
      if (stored) {
        passwordHash = JSON.parse(stored).passwordHash
      }

      const response = await fetch('/api/admin/mark-paid', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${passwordHash}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ id })
      })

      if (!response.ok) {
        throw new Error('Update failed')
      }

      toast.success('Transaction marked as paid!')
      fetchLogs()
      if (selectedLog && selectedLog._id === id) {
        setSelectedLog({ ...selectedLog, status: 'Completed', paidAt: new Date().toISOString() })
      }
    } catch (error: any) {
      console.error(error)
      toast.error(error.message || 'Update failed')
    }
  }

  const yearOptions = [
    { value: 1, label: '1 Year' },
    { value: 2, label: '2 Years' },
    { value: 3, label: '3 Years' }
  ]

  const calculateTotal = () => {
    const price = parseFloat(totalPrice) || 0
    const discount = parseFloat(discountAmount) || 0
    return Math.max(price - discount, 0)
  }

  const generatePaymentLink = () => {
    const price = parseFloat(totalPrice) || 0
    const discount = parseFloat(discountAmount) || 0

    if (discount > price) {
      toast.error('Discount cannot be greater than total price!')
      return
    }

    const gatewayFlag = selectedGateway === 'authorize' ? 'GA' : selectedGateway === 'online' ? 'GO' : selectedGateway === 'antom' ? 'GAN' : selectedGateway === 'mor' ? 'GM' : selectedGateway === 'shopify' ? 'GSH' : selectedGateway === 'paydollar' ? 'GPD' : 'GT'
    let paymentString = '';

    if (['a','b','c','d','e','f','g','h','i','j','k','l','m'].includes(selectedEdition)) {
      const dVal = Math.round((Number(discountAmount) || 0) * 100)
      const dStr = dVal.toString(36)
      const tVal = Math.round(calculateTotal() * 100)
      const tStr = tVal.toString(36)
      paymentString = `S${selectedEdition}K${dStr}M${tStr}${gatewayFlag}`
    } else {
      const editionMap: Record<string, string> = { silver: 'S', gold: 'G', platinum: 'P', diamond: 'D', fsp: 'F', whop: 'W' }
      const shortEdition = editionMap[selectedEdition] || 'S'

      const uStr = users.toString(36)
      const yStr = selectedYears.toString(36)
      const dVal = Math.round((Number(discountAmount) || 0) * 100)
      const dStr = dVal.toString(36)
      const tVal = Math.round(calculateTotal() * 100)
      const tStr = tVal.toString(36)
      
      paymentString = `${uStr}${shortEdition}${yStr}K${dStr}M${tStr}${gatewayFlag}`
    }
    const isLocalhost = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    const base = isLocalhost ? window.location.origin : (process.env.NEXT_PUBLIC_BASE_URL || window.location.origin);
    if (paymentString) {
      setPaymentLink(`${base}/invoice/${paymentString}`)
    }
  }

  const handleCopyLink = () => {
    navigator.clipboard.writeText(paymentLink)
    setCopiedLink(true)
    toast.success('Payment link copied!')
    setTimeout(() => setCopiedLink(false), 2000)
  }

  // --- Bulk Email: spreadsheet parsing -------------------------------------
  // Header matching is loose (case/space/punctuation-insensitive) so a re-saved
  // or lightly-renamed sheet still imports instead of silently dropping columns.
  const BULK_COLUMN_ALIASES: Record<string, string[]> = {
    companyName:   ['company name', 'company'],
    firstName:     ['first name', 'firstname'],
    lastName:      ['last name', 'lastname'],
    email:         ['email', 'email address', 'e mail'],
    amountDueUSD:  ['amount due usd', 'amount due', 'amount', 'price', 'amount usd'],
    dueDate:       ['due date', 'next due date', 'payment due date', 'billing date', 'renewal date', 'renewal'],
    cancellationDate: ['cancellation date', 'cancel date', 'cancellation'],
    product:       ['product', 'affected subscriptions', 'subscription', 'plan'],
    paymentMethod: ['current payment method', 'payment method', 'card'],
    licenseNumber: ['license number', 'licence number', 'license'],
    can:           ['can', 'customer account number', 'account number'],
  }

  const normaliseHeader = (h: string) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

  const handleBulkFile = async (file: File) => {
    setBulkResult(null)
    setBulkParseErrors([])
    setBulkRows([])
    setBulkFileName(file.name)

    try {
      const buf = await file.arrayBuffer()
      // Deliberately NOT using cellDates — letting SheetJS build Date objects makes the
      // result depend on the browser's timezone, which shifts dates a day for users east
      // of Greenwich. We read the raw Excel serial instead and convert it arithmetically.
      const wb = XLSX.read(buf)
      const sheet = wb.Sheets[wb.SheetNames[0]]
      if (!sheet) throw new Error('The workbook has no sheets.')

      // raw:true is essential — without it SheetJS returns its own formatted text for date
      // cells, rendered in UTC, which lands a day early for anyone east of Greenwich.
      // With raw:true (plus cellDates above) date cells arrive as Date objects instead.
      const matrix: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: '', raw: true })
      if (matrix.length < 2) throw new Error('No data rows found — the sheet only has headers.')

      const headers = (matrix[0] || []).map(normaliseHeader)
      const colIndex: Record<string, number> = {}
      for (const [field, aliases] of Object.entries(BULK_COLUMN_ALIASES)) {
        const idx = headers.findIndex(h => aliases.includes(h))
        if (idx !== -1) colIndex[field] = idx
      }

      const missing = ['email', 'amountDueUSD', 'dueDate', 'cancellationDate', 'product'].filter(f => !(f in colIndex))
      if (missing.length) {
        const labels: Record<string, string> = {
          email: 'Email', amountDueUSD: 'Amount Due (USD)', dueDate: 'Due Date', cancellationDate: 'Cancellation Date', product: 'Product',
        }
        throw new Error(`Required column(s) not found: ${missing.map(m => labels[m]).join(', ')}. Download the template below for the expected headers.`)
      }

      const ymd = (d: Date) =>
        `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`

      const toIsoDate = (v: any) => {
        // Excel-native date cell: a serial counting days from 1899-12-30 (the offset already
        // absorbs Excel's fictional 1900 leap day). Done in UTC so no timezone can shift it.
        if (typeof v === 'number' && isFinite(v) && v > 0) {
          return ymd(new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000))
        }
        if (v instanceof Date && !isNaN(v.getTime())) return ymd(v)
        return String(v ?? '').trim()
      }
      const cell = (row: any[], field: string) =>
        field in colIndex ? String(row[colIndex[field]] ?? '').trim() : ''

      const parsed = matrix.slice(1)
        .map((row, i) => ({
          rowNumber: i + 2, // 1-indexed, +1 for the header row — matches what they see in Excel
          companyName:   cell(row, 'companyName'),
          firstName:     cell(row, 'firstName'),
          lastName:      cell(row, 'lastName'),
          email:         cell(row, 'email'),
          amountDueUSD:  cell(row, 'amountDueUSD').replace(/[$,]/g, ''),
          dueDate:       toIsoDate(row[colIndex.dueDate]),
          cancellationDate: toIsoDate(row[colIndex.cancellationDate]),
          product:       cell(row, 'product'),
          paymentMethod: cell(row, 'paymentMethod'),
          licenseNumber: cell(row, 'licenseNumber'),
          can:           cell(row, 'can'),
        }))
        // drop fully-blank rows and the greyed-out example row shipped in the template
        .filter(r => Object.entries(r).some(([k, v]) => k !== 'rowNumber' && v))

      // The template ships with a greyed-out example row; skipping it silently would
      // otherwise leave "no rows found" looking like a parse failure.
      const withoutExample = parsed.filter(r => r.email.toLowerCase() !== 'jane@acme.com')

      if (!withoutExample.length) {
        throw new Error(parsed.length
          ? 'This is the blank template — it only contains the example row. Replace that row with your recipients and upload it again.'
          : 'No usable data rows found. Check that your recipients start on row 2, directly under the headers.')
      }
      setBulkRows(withoutExample)
      toast.success(`Loaded ${withoutExample.length} row${withoutExample.length === 1 ? '' : 's'} from ${file.name}`)
    } catch (err: any) {
      setBulkParseErrors([err?.message || 'Could not read that file.'])
      toast.error(err?.message || 'Could not read that file.')
    }
  }

  /** Checks which of the loaded rows already got this same type of email before, so the
   *  preview can flag a likely duplicate before the send happens rather than after. */
  const checkBulkSendHistory = async (rows: any[], type: 'failed' | 'success') => {
    const emails = [...new Set(rows.map(r => String(r.email || '').trim()).filter(Boolean))]
    if (!emails.length) { setBulkSendHistory({}); return }

    setIsCheckingBulkHistory(true)
    try {
      const stored = localStorage.getItem('adminAuth')
      const passwordHash = stored ? JSON.parse(stored).passwordHash : ''
      const res = await fetch('/api/admin/bulk-email-history', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${passwordHash}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ emails, type: type === 'success' ? 'receipt' : 'reminder' }),
      })
      const data = await res.json()
      if (res.ok) setBulkSendHistory(data.history || {})
      // A failed lookup just means the warnings don't show this pass — not worth
      // blocking the whole preview over, so it fails silently.
    } catch {
      // ignore — see comment above
    } finally {
      setIsCheckingBulkHistory(false)
    }
  }

  useEffect(() => {
    if (!bulkRows.length) { setBulkSendHistory({}); return }
    checkBulkSendHistory(bulkRows, bulkType)
  }, [bulkRows, bulkType])

  /** null when this recipient has no prior send of the current type on record. Otherwise
   *  a formatted date plus whether it falls inside the "too soon" window, which the
   *  preview renders as a danger badge instead of a plain date. */
  const priorSendFor = (email: string): { label: string; isRecent: boolean } | null => {
    const key = String(email || '').trim().toLowerCase()
    const sentAt = bulkSendHistory[key]
    if (!sentAt) return null
    const sentDate = new Date(sentAt)
    if (isNaN(sentDate.getTime())) return null
    const isRecent = Date.now() - sentDate.getTime() < BULK_HISTORY_DANGER_MS
    const label = formatDateMMDDYYYY(sentDate) + ', ' + sentDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    return { label, isRecent }
  }

  /** How many rows about to be sent already got this same type of email within the last
   *  week — surfaced in the confirmation step so a likely duplicate is caught right before
   *  the send, not just visible if the admin happens to scroll the preview table. */
  const bulkRecentDuplicateCount = useMemo(
    () => bulkRows.filter(r => priorSendFor(r.email)?.isRecent).length,
    [bulkRows, bulkSendHistory]
  )

  /** Asks Resend for the real outcome of anything still sitting on an interim status.
   *  Covers what the webhook cannot: local development, and suppressed addresses, which
   *  emit no events at all and would otherwise stay "accepted" indefinitely. */
  const reconcileDelivery = async () => {
    setIsReconciling(true)
    try {
      const stored = localStorage.getItem('adminAuth')
      const passwordHash = stored ? JSON.parse(stored).passwordHash : ''
      const res = await fetch('/api/admin/reconcile-delivery', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${passwordHash}`, 'Content-Type': 'application/json' },
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Delivery check failed')

      if (data.checked === 0) toast.success('Every message already has a final status.')
      else if (data.updated === 0) toast.success(`Checked ${data.checked} — no change yet.`)
      else {
        const bounced = (data.changes || []).filter((c: any) => c.to === 'bounced').length
        toast.success(`Updated ${data.updated} of ${data.checked}${bounced ? ` — ${bounced} bounced` : ''}`)
      }
      fetchEmailLogs()
    } catch (err: any) {
      toast.error(err?.message || 'Delivery check failed')
    } finally {
      setIsReconciling(false)
    }
  }

  const runBulkSend = async (dryRun: boolean) => {
    if (!bulkRows.length) return
    setBulkIsSending(true)
    setBulkResult(null)
    try {
      const stored = localStorage.getItem('adminAuth')
      const passwordHash = stored ? JSON.parse(stored).passwordHash : ''

      // A reminder email's only CTA is "Update now" — if a row's product text can't be
      // matched to a checkout gateway, emailTemplates.ts silently falls back to a mailto:
      // link, so the button just opens a reply instead of a real checkout. Withhold those
      // rows here rather than ever sending one, and report them as skipped like any other
      // invalid row.
      const linkless = bulkType === 'failed'
        ? bulkRows.filter(r => r.product && String(r.product).trim() && !buildBulkUpdateLink(Number(r.amountDueUSD) || 0, r.product))
        : []
      const linklessIds = new Set(linkless.map(r => r.rowNumber))
      const linklessResults = linkless.map(r => ({
        rowNumber: r.rowNumber,
        email: String(r.email ?? ''),
        status: 'skipped' as const,
        reason: `Product "${r.product}" doesn't match a known plan — no checkout link could be built`,
      }))

      // Recipients who already got this same email type within the danger window —
      // withheld the same way when the toggle is on, so a spreadsheet re-run doesn't
      // double-email anyone by accident.
      const duplicates = skipRecentDuplicates
        ? bulkRows.filter(r => !linklessIds.has(r.rowNumber) && isRecentDuplicate(r.email))
        : []
      const duplicateIds = new Set(duplicates.map(r => r.rowNumber))
      const duplicateResults = duplicates.map(r => ({
        rowNumber: r.rowNumber,
        email: String(r.email ?? ''),
        status: 'skipped' as const,
        reason: `Already sent a ${bulkType === 'failed' ? 'reminder' : 'receipt'} within the last 7 days`,
      }))

      const withheldResults = [...linklessResults, ...duplicateResults]
      const sendRows = bulkRows.filter(r => !linklessIds.has(r.rowNumber) && !duplicateIds.has(r.rowNumber))

      const res = await fetch('/api/admin/bulk-email', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${passwordHash}`, 'Content-Type': 'application/json' },
        // The link has to be built here, not server-side: it needs the browser's origin,
        // matching how the Payment Links and Send Email tabs already generate theirs.
        body: JSON.stringify({
          rows: sendRows.map(r => ({
            ...r,
            updateUrl: buildBulkUpdateLink(Number(r.amountDueUSD), r.product) || undefined,
          })),
          type: bulkType,
          dryRun,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Bulk send failed')

      const merged = {
        ...data,
        total: data.total + withheldResults.length,
        skipped: data.skipped + withheldResults.length,
        results: [...data.results, ...withheldResults].sort((a: any, b: any) => a.rowNumber - b.rowNumber),
      }
      setBulkResult(merged)
      if (dryRun) {
        toast.success(`Dry run: ${data.wouldSend} would send, ${merged.skipped} skipped`)
      } else {
        toast.success(`Sent ${data.sent}, skipped ${merged.skipped}`)
        fetchEmailLogs()
      }
    } catch (err: any) {
      // Also surface it on the page — a toast can be missed or scrolled past, and a
      // silent failure here looks identical to the button doing nothing.
      setBulkParseErrors([err?.message || 'Bulk send failed'])
      toast.error(err?.message || 'Bulk send failed')
    } finally {
      setBulkIsSending(false)
    }
  }

  // QuickBooks Payroll recurring subscription tiers (Shopify selling plan — fixed monthly prices).
  const PAYROLL_SUBSCRIPTION_TIERS = [49.87, 98.78, 149.10, 198.70, 298.00, 349.89]
  const [copiedSubTier, setCopiedSubTier] = useState<number | null>(null)

  const copySubscriptionLink = (tierPrice: number) => {
    const tVal = Math.round(tierPrice * 100)
    const tStr = tVal.toString(36)
    const paymentString = `SmK0M${tStr}GSHS`

    const isLocalhost = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    const base = isLocalhost ? window.location.origin : (process.env.NEXT_PUBLIC_BASE_URL || window.location.origin);
    const link = `${base}/invoice/${paymentString}`

    navigator.clipboard.writeText(link)
    setCopiedSubTier(tierPrice)
    toast.success(`$${tierPrice.toFixed(2)}/mo link copied!`)
    setTimeout(() => setCopiedSubTier(null), 2000)
  }

  const downloadPDF = async (log: any) => {
    try {
      const doc = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4'
      })

      const primaryColor = [44, 160, 28] // #2ca01c
      const darkColor = [33, 37, 41]
      const grayColor = [108, 117, 125]

      // Extract initials for watermark
      const firstInitial = log.firstName ? log.firstName.charAt(0).toUpperCase() : '';
      const lastInitial = log.lastName ? log.lastName.charAt(0).toUpperCase() : '';
      const initials = `${firstInitial}${lastInitial}`;
      const watermarkText = `Initial: ${initials}`;

      // Distinguishes multiple charges for the same subscriber (e.g. monthly recurring
      // payments), which would otherwise all produce an identically-named PDF.
      const dateSuffix = (() => {
        const d = new Date(log.paidAt || log.createdAt || log.agreedTimestamp);
        return isNaN(d.getTime()) ? '' : `_${d.toISOString().slice(0, 10)}`;
      })();

      const drawWatermark = () => {
        doc.setFont('Helvetica', 'bold');
        doc.setFontSize(18);
        // Near black color for watermark
        doc.setTextColor(75, 75, 75);
        // Position at the very bottom right corner of the page (less padding)
        doc.text(watermarkText, 198, 288, { align: 'right' });
        
        // CRITICAL: Reset the text color back to dark so the terms text is visible
        doc.setTextColor(darkColor[0], darkColor[1], darkColor[2]);
      };

      const termsText = `TERMS AND CONDITIONS
Last Updated: May 27, 2026

1. Introduction
Welcome to QB Enterprise ("Company," "we," "us," or "our"). We are a software development company providing custom software, licenses, subscriptions, and related development services ("Services"). By accessing or using our Services, you ("Customer," "you," or "your") agree to be bound by these Terms and Conditions ("Terms"). If you do not agree, do not use our Services.

2. Services
QB Enterprise develops, delivers, and supports software products including but not limited to:
- Custom software development
- Software as a Service (SaaS) subscriptions
- Perpetual software licenses
- Maintenance and support packages
- Consulting and integration services
Specific deliverables, timelines, and fees will be outlined in separate Statements of Work (SOW) or invoices.

3. Payment Terms
3.1 Fees
All fees for Services are due in full as stated in the applicable invoice or SOW. We accept payments via credit card, bank transfer, ACH, and Wire.

3.2 No Refunds
ALL SALES ARE FINAL. No refunds, credits, or exchanges will be issued for any reason, including but not limited to:
- Change of mind or business needs
- Underutilization of software
- Compatibility issues not previously disclosed in writing
- Delays in delivery caused by customer's failure to provide required information or cooperation
- Discontinuation of a product or feature
Once payment is made, the amount is non-refundable.

3.3 No Chargebacks
By accepting these Terms, you expressly agree NOT to initiate a chargeback with your bank or credit card issuer for any payment made to QB Enterprise. You acknowledge that a chargeback constitutes a material breach of these Terms.

4. Chargeback Liability and Legal Consequences
If you file a chargeback against any sale made by QB Enterprise:
1. Breach of Contract - The chargeback will be treated as a material breach of these Terms.
2. Immediate Obligation - You will immediately owe QB Enterprise the full amount of the disputed charge, plus any fees imposed on us by our payment processors.
3. Legal Consciousness - You acknowledge that filing a fraudulent or improper chargeback is a willful act with legal consequences.
4. Legal and Collection Costs - You agree to pay all costs incurred by QB Enterprise to recover the charged-back amount, including but not limited to:
   - Attorney fees (actual, not necessarily statutory)
   - Collection agency fees
   - Court costs
   - Arbitration fees
   - Any other costs related to enforcing this agreement
5. Reporting - We reserve the right to report chargeback abuse to credit reporting agencies or law enforcement.

5. Delivery and Acceptance
Software deliverables are deemed accepted upon delivery (electronic or physical). Any defects must be reported within 15 days of delivery, and our sole obligation shall be to attempt a fix at our discretion. Failure to report defects within this period constitutes final acceptance. Refunds remain prohibited even in the event of defects; our liability is limited to repair or replacement of the software at no additional cost.

6. Intellectual Property
All software, code, documentation, and related materials remain the intellectual property of QB Enterprise or its licensors. Customer receives only a non-exclusive, non-transferable license as described in the relevant SOW. No ownership rights are transferred.

7. Limitation of Liability
To the maximum extent permitted by law:
- QB Enterprise is not liable for any indirect, incidental, special, or consequential damages, including lost profits or data.
- Our total liability for any claim arising from these Terms or the Services shall not exceed the amount paid by you to us in the 12 months preceding the claim.
This limitation applies even if we have been advised of the possibility of such damages.

8. Governing Law and Dispute Resolution
These Terms shall be governed by the laws of Delaware, USA, without regard to conflict of laws principles.
Any dispute arising out of or relating to these Terms or the Services, including but not limited to chargeback disputes, shall be resolved exclusively through binding arbitration in accordance with the rules of the American Arbitration Association (AAA). The arbitration shall take place in Delaware, and judgment on the award may be entered in any court having jurisdiction. Notwithstanding the foregoing, QB Enterprise may seek injunctive or other equitable relief in any court of competent jurisdiction to prevent or stop a chargeback or unauthorized use of its intellectual property.

9. Indemnification
You agree to indemnify, defend, and hold harmless QB Enterprise and its officers, employees, and agents from any claims, damages, losses, or expenses (including attorney fees) arising from:
- Your breach of these Terms (especially the no-chargeback provision)
- Your misuse of our software
- Any dispute between you and your payment provider regarding a chargeback

10. Severability
If any provision of these Terms is found to be unenforceable or invalid, that provision shall be limited or eliminated to the minimum extent necessary, and the remaining provisions shall remain in full force and effect.

11. Amendments
QB Enterprise reserves the right to modify these Terms at any time. Continued use of our Services after changes constitutes acceptance of the new Terms. For one-time software purchases, the Terms in effect at the time of purchase apply.

12. Entire Agreement
These Terms, together with any SOW or invoice, constitute the entire agreement between you and QB Enterprise concerning the Services and supersede all prior agreements.

13. Contact Information
For questions about these Terms or to report a violation, contact:
QB Enterprise
Email: contact@qbenterprise.us
Phone: (888) 829 8848
Address: 4650 S Hampton Rd, Suite 102, Dallas, TX 75232

By making a payment to QB Enterprise, you acknowledge that you have read, understood, and agree to be bound by these Terms, including the no-refund and no-chargeback provisions and the liability for legal fees arising from a chargeback.`;

      // --- RENDER TERMS AND CONDITIONS (PAGINATED) ---
      
      // Draw QB ENTERPRISE Header on the First Page
      doc.setFont('Helvetica', 'bold')
      doc.setFontSize(22)
      doc.setTextColor(primaryColor[0], primaryColor[1], primaryColor[2])
      doc.text('QB ENTERPRISE', 20, 25)

      doc.setFont('Helvetica', 'normal');
      doc.setFontSize(10);
      doc.setTextColor(darkColor[0], darkColor[1], darkColor[2]);

      // Set width to 160 to prevent bold text from spilling off the edge
      const lines = doc.splitTextToSize(termsText, 160); 
      
      // Start lower on the first page to make room for the header
      let cursorY = 40;
      const marginY = 280; // Bottom margin

      drawWatermark();

      for (let i = 0; i < lines.length; i++) {
        // Detect section headers roughly to make them bold
        const line = lines[i];
        if (
          line === 'TERMS AND CONDITIONS' || 
          /^[0-9]+\.\s[A-Z]/.test(line) || // matches "1. Introduction"
          /^[0-9]+\.[0-9]+\s[A-Z]/.test(line) // matches "3.1 Fees"
        ) {
          doc.setFont('Helvetica', 'bold');
          if (line === 'TERMS AND CONDITIONS') doc.setFontSize(14);
          else doc.setFontSize(10); // Keep size 10 to prevent wrapping issues
        } else {
          doc.setFont('Helvetica', 'normal');
          doc.setFontSize(10);
        }

        doc.text(line, 20, cursorY);
        cursorY += 6; // Line height

        // If we are at the bottom of the page, add a new one
        if (cursorY >= marginY && i < lines.length - 1) {
          doc.addPage();
          drawWatermark();
          cursorY = 20; // reset cursor higher for subsequent pages since they don't have the big header
        }
      }

      // --- ADD FINAL PAGE FOR CERTIFICATE ---
      doc.addPage();

      const drawDivider = (y: number) => {
        doc.setDrawColor(220, 224, 230)
        doc.setLineWidth(0.5)
        doc.line(20, y, 190, y)
      }

      // --- CERTIFICATE HEADER ---
      doc.setFontSize(14)
      doc.setFont('Helvetica', 'bold')
      doc.setTextColor(darkColor[0], darkColor[1], darkColor[2])
      doc.text('CERTIFICATE OF CONSENT & PURCHASE AGREEMENT', 100, 35, { align: 'center' })
      
      drawDivider(42)

      // --- SIGNATURE METADATA ---
      doc.setFontSize(10)
      doc.setFont('Helvetica', 'bold')
      doc.text('ELECTRONIC SIGNATURE METADATA', 20, 50)

      doc.setFont('Helvetica', 'normal')
      doc.setTextColor(darkColor[0], darkColor[1], darkColor[2])
      
      // Shift metaY up since we removed the main header from this page
      const metaY = 57
      doc.text(`Consent Record ID:   ${log._id}`, 20, metaY)

      const timeString = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }).format(new Date(log.agreedTimestamp)) + ' EST';

      doc.text(`Timestamp:          ${timeString}`, 20, metaY + 6)
      doc.text(`IP Address:         ${log.ipAddress}`, 20, metaY + 12)
      doc.text(`Device Type:        ${log.deviceType || 'Desktop'}`, 20, metaY + 18)
      doc.text(`Browser / Client:   ${log.browser || 'Unknown'}`, 20, metaY + 24)
      doc.text(`Consent Agreement:  AGREED (Terms & Privacy explicitly checked by client)`, 20, metaY + 30)
      
      drawDivider(metaY + 36)

      // --- CUSTOMER DETAILS ---
      doc.setFont('Helvetica', 'bold')
      doc.text('CUSTOMER BILLING DETAILS', 20, metaY + 46)

      doc.setFont('Helvetica', 'normal')
      const profileY = metaY + 53
      doc.text(`Full Name:          ${log.firstName} ${log.lastName}`, 20, profileY)
      doc.text(`Email Address:      ${log.email}`, 20, profileY + 6)
      doc.text(`Company Name:       ${log.companyName || 'N/A'}`, 20, profileY + 12)
      let formattedEin = log.ein || 'N/A';
      if (formattedEin !== 'N/A' && formattedEin.replace(/\D/g, '').length === 9) {
        const d = formattedEin.replace(/\D/g, '');
        formattedEin = `${d.slice(0, 2)}-${d.slice(2)}`;
      }
      doc.text(`EIN:                ${formattedEin}`, 20, profileY + 18)
      doc.text(`Phone Number:       ${log.phone || 'N/A'}`, 20, profileY + 24)
      doc.text(`Street Address:     ${log.address}`, 20, profileY + 30)
      doc.text(`City & State:       ${log.city}, ${log.state}`, 20, profileY + 36)
      doc.text(`ZIP Code & Country: ${log.zipCode}, ${log.country || 'US'}`, 20, profileY + 42)

      drawDivider(profileY + 48)

      // --- PLAN SUMMARY ---
      doc.setFont('Helvetica', 'bold')
      doc.text('ORDER & SUBSCRIPTION SUMMARY', 20, profileY + 58)

      doc.setFont('Helvetica', 'normal')
      const orderY = profileY + 65
      doc.text(`Product Name:       ${log.planDetails || 'QuickBooks Enterprise'}`, 20, orderY)
      doc.text(`Total Price:        $${log.amountUSD.toFixed(2)} USD`, 20, orderY + 6)
      doc.text(`Reconciliation:     ${log.status === 'Completed' ? 'Completed & Paid' : 'Pending Payment'}`, 20, orderY + 12)
      let orderLineOffset = 12
      if (log.paymentMethodLabel) {
        orderLineOffset += 6
        doc.text(`Payment Method:     ${log.paymentMethodLabel}`, 20, orderY + orderLineOffset)
      }
      if (log.whopSessionId) {
        orderLineOffset += 6
        doc.text(`Whop Session ID:    ${log.whopSessionId}`, 20, orderY + orderLineOffset)
      }

      if (log.clientSignatureBase64) {
        const sigY = orderY + orderLineOffset + 17;
        
        doc.setFont('Times', 'normal')
        doc.setFontSize(14)
        doc.setTextColor(0, 0, 0)
        doc.text('Customer Signature:', 20, sigY + 13)
        
        // Draw purplish-blue bracket with pseudo-curves
        doc.setDrawColor(68, 0, 230) // Purple-blue
        doc.setLineWidth(0.6)
        
        // Top curve
        doc.line(65, sigY + 2, 66, sigY + 1)
        doc.line(66, sigY + 1, 68, sigY + 1)
        // Vertical line
        doc.line(65, sigY + 2, 65, sigY + 21)
        // Bottom curve
        doc.line(65, sigY + 21, 66, sigY + 22)
        doc.line(66, sigY + 22, 68, sigY + 22)
        
        // Signed by text
        doc.setFontSize(8)
        doc.setFont('Helvetica', 'bold')
        doc.setTextColor(0, 0, 0)
        doc.text('Signed by:', 69, sigY + 2.5)
        
        // Signature Image
        try {
          const props = doc.getImageProperties(log.clientSignatureBase64);
          const imgRatio = props.width / props.height;
          let imgHeight = 14;
          let imgWidth = 14 * imgRatio;
          
          // Cap the width so it doesn't overflow the page
          if (imgWidth > 80) {
            imgWidth = 80;
            imgHeight = 80 / imgRatio;
          }
          
          const yOffset = (15 - imgHeight) / 2;
          doc.addImage(log.clientSignatureBase64, 'PNG', 69, sigY + 3 + yOffset, imgWidth, imgHeight);
        } catch (e) {
          doc.addImage(log.clientSignatureBase64, 'PNG', 69, sigY + 4, 50, 15);
        }
        
        // Transaction ID text
        doc.setFontSize(7)
        doc.setFont('Helvetica', 'normal')
        doc.setTextColor(100, 100, 100)
        const transId = log._id ? log._id.toString() : 'N/A'
        const shortId = transId.length > 15 ? transId.substring(0, 15) + '...' : transId
        doc.text(`Transaction ID: ${shortId}`, 69, sigY + 23.5)
        
        // Date on right
        doc.setFont('Times', 'normal')
        doc.setFontSize(14)
        doc.setTextColor(0, 0, 0)
        const dateStr = formatDateMMDDYYYY(log.agreedTimestamp, 'America/New_York') + ' EST'
        doc.text(`Date:  ${dateStr}`, 150, sigY + 13)
      }

      // --- Payment Proof (Online Payment only) ---
      // Skip jsPDF page generation if the proof is a PDF (we will merge pages directly using pdf-lib)
      if (log.paymentGateway === 'Online Payment' && log.paymentProofType !== 'pdf') {
        doc.addPage();
        drawWatermark();

        // Header
        doc.setFillColor(124, 58, 237);
        doc.rect(0, 0, 210, 16, 'F');
        doc.setFont('Helvetica', 'bold');
        doc.setFontSize(10);
        doc.setTextColor(255, 255, 255);
        doc.text('PAYMENT PROOF ATTACHMENT', 20, 10.5);

        doc.setFont('Helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(darkColor[0], darkColor[1], darkColor[2]);

        // Metadata block
        doc.setFillColor(248, 245, 255);
        doc.roundedRect(15, 22, 180, 38, 3, 3, 'F');
        doc.setFont('Helvetica', 'bold');
        doc.setFontSize(8);
        doc.setTextColor(100, 80, 160);
        doc.text('TRANSACTION DETAILS', 20, 30);
        doc.setFont('Helvetica', 'normal');
        doc.setTextColor(darkColor[0], darkColor[1], darkColor[2]);
        doc.text(`Gateway:`, 20, 38);
        doc.text(`Online Payment`, 60, 38);
        doc.text(`Submitted by:`, 20, 44);
        doc.text(`${log.firstName || ''} ${log.lastName || ''}`, 60, 44);
        doc.text(`Email:`, 20, 50);
        doc.text(`${log.email || 'N/A'}`, 60, 50);
        doc.text(`Reference ID:`, 20, 56);
        doc.setFont('Courier', 'normal');
        doc.text(`${log._id}`, 60, 56);
        doc.setFont('Helvetica', 'normal');
        doc.text(`Payment Type:`, 110, 38);
        doc.text(`${log.paymentType === 'wire_ach' ? 'Wire/ACH' : log.paymentType === 'credit_card' ? 'Credit Card' : 'N/A'}`, 150, 38);
        doc.text(`Amount:`, 110, 44);
        doc.setTextColor(44, 160, 28);
        doc.setFont('Helvetica', 'bold');
        doc.text(`$${Number(log.amountUSD || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })} USD`, 150, 44);
        doc.setFont('Helvetica', 'normal');
        doc.setTextColor(darkColor[0], darkColor[1], darkColor[2]);

        if (!log.paymentProofUrl) {
          // No proof uploaded yet
          doc.setFontSize(10);
          doc.setTextColor(180, 120, 0);
          doc.text('⚠  No payment proof file uploaded yet.', 20, 75);
        } else if (log.paymentProofType === 'image') {
          // Embed image proof
          try {
            doc.setFontSize(9);
            doc.setTextColor(80, 80, 80);
            doc.text('Proof Image:', 20, 70);

            // Fetch the image via proxy and convert to base64 for cross-origin embedding
            const imgResponse = await fetch(`/api/proxy-fetch?url=${encodeURIComponent(log.paymentProofUrl)}`);
            const imgBlob = await imgResponse.blob();
            const imgBase64: string = await new Promise((res, rej) => {
              const reader = new FileReader();
              reader.onload = () => res(reader.result as string);
              reader.onerror = rej;
              reader.readAsDataURL(imgBlob);
            });

            const img = new Image();
            await new Promise<void>((res, rej) => {
              img.onload = () => res();
              img.onerror = rej;
              img.src = imgBase64;
            });

            const maxW = 170;
            const maxH = 190;
            const ratio = img.naturalWidth / img.naturalHeight;
            let pw = maxW;
            let ph = maxW / ratio;
            if (ph > maxH) { ph = maxH; pw = maxH * ratio; }
            const xCenter = (210 - pw) / 2;

            doc.addImage(imgBase64, 'JPEG', xCenter, 75, pw, ph);

            // URL below image
            doc.setFontSize(7);
            doc.setTextColor(100, 100, 200);
            const wrappedUrl = doc.splitTextToSize(`Source: ${log.paymentProofUrl}`, 170);
            doc.text(wrappedUrl, 20, 75 + ph + 6);
          } catch (imgErr) {
            doc.setFontSize(9);
            doc.setTextColor(180, 0, 0);
            doc.text('Could not embed image. Access via URL below:', 20, 72);
            doc.setTextColor(0, 0, 200);
            const wrappedUrl = doc.splitTextToSize(log.paymentProofUrl, 170);
            doc.text(wrappedUrl, 20, 80);
          }
        } else {
          // PDF proof — show link with instructions
          doc.setFontSize(10);
          doc.setTextColor(80, 80, 80);
          doc.text('Proof of payment was submitted as a PDF document.', 20, 72);
          doc.text('Open the link below to view the original file:', 20, 80);

          // Draw a button-style box around the URL
          doc.setDrawColor(124, 58, 237);
          doc.setLineWidth(0.5);
          doc.roundedRect(15, 86, 180, 14, 2, 2, 'S');
          doc.setFont('Helvetica', 'bold');
          doc.setFontSize(8);
          doc.setTextColor(124, 58, 237);
          const wrappedUrl = doc.splitTextToSize(log.paymentProofUrl, 168);
          doc.text(wrappedUrl, 20, 95);

          doc.setFont('Helvetica', 'normal');
          doc.setFontSize(8);
          doc.setTextColor(120, 120, 120);
          doc.text('Note: Copy and paste the URL above into a browser to view the proof PDF.', 20, 108);
          doc.text('The file is stored securely in Cloudinary and accessible to authorized parties only.', 20, 115);
        }
      }

      // --- FOOTER ---
      doc.setFontSize(8)
      doc.setFont('Helvetica', 'oblique')
      doc.setTextColor(grayColor[0], grayColor[1], grayColor[2])
      const footerText = 'This certificate serves as legally binding digital evidence that the customer designated above explicitly agreed to the Terms of Service when initiating their payment. The electronic signature was recorded with client billing metadata, network details, and browser fingerprints.'
      
      const splitText = doc.splitTextToSize(footerText, 170)
      doc.text(splitText, 20, 260)

      // ── Merge proof PDF pages if this is an Online Payment with a PDF proof ──
      if (log.paymentGateway === 'Online Payment' && log.paymentProofType === 'pdf' && log.paymentProofUrl) {
        try {
          toast.loading('Merging payment proof PDF...', { id: 'pdf-merge' });

          // 1. Export jsPDF output as ArrayBuffer
          const consentPdfBytes = doc.output('arraybuffer');

          // 2. Load the consent log PDF into pdf-lib
          const mergedDoc = await PDFDocument.load(consentPdfBytes, { ignoreEncryption: true });

          // 3. Fetch the proof PDF from Cloudinary via proxy
          let pdfFetchUrl = log.paymentProofUrl;
          if (!pdfFetchUrl.toLowerCase().endsWith('.pdf') && !pdfFetchUrl.toLowerCase().endsWith('.txt')) {
            pdfFetchUrl = pdfFetchUrl + '.txt'; // Default to txt fallback just in case
          }
          
          const proofResponse = await fetch(`/api/proxy-fetch?url=${encodeURIComponent(pdfFetchUrl)}`);
          if (!proofResponse.ok) throw new Error('Could not fetch proof PDF from Cloudinary.');
          const proofPdfBytes = await proofResponse.arrayBuffer();

          // 4. Load the proof PDF and copy all its pages into the merged doc
          const proofDoc = await PDFDocument.load(proofPdfBytes, { ignoreEncryption: true });
          const proofPageCount = proofDoc.getPageCount();
          const copiedPages = await mergedDoc.copyPages(proofDoc, Array.from({ length: proofPageCount }, (_, i) => i));

          // Draw "Payment Proof" title at the top of the first merged page
          if (copiedPages.length > 0) {
            const firstPage = copiedPages[0];
            const helveticaBold = await mergedDoc.embedFont(StandardFonts.HelveticaBold);
            firstPage.drawText('Payment Proof', {
              x: 20,
              y: firstPage.getHeight() - 25,
              size: 11,
              font: helveticaBold,
              color: rgb(0.48, 0.22, 0.92), // Violet
            });
          }

          copiedPages.forEach(page => mergedDoc.addPage(page));

          // 5. Save and download the merged PDF
          const mergedPdfBytes = await mergedDoc.save();
          const blob = new Blob([mergedPdfBytes], { type: 'application/pdf' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `Consent_Certificate_${log.lastName}_${log.firstName}${dateSuffix}.pdf`;
          a.click();
          URL.revokeObjectURL(url);

          toast.dismiss('pdf-merge');
          toast.success('PDF Certificate downloaded (with proof attached)!');
        } catch (mergeErr: any) {
          toast.dismiss('pdf-merge');
          console.error('[PDF Merge Error]', mergeErr);
          // Fallback: download consent log only
          doc.save(`Consent_Certificate_${log.lastName}_${log.firstName}${dateSuffix}.pdf`);
          toast.success('PDF downloaded (proof merge failed — downloading consent log only).');
        }
      } else {
        // No proof to merge — standard download
        doc.save(`Consent_Certificate_${log.lastName}_${log.firstName}${dateSuffix}.pdf`)
        toast.success('PDF Certificate downloaded!')
      }
    } catch (err) {
      console.error(err)
      toast.error('Failed to generate PDF')
    }
  }

  /** jsPDF's built-in Helvetica only has Latin-1 + a few Windows-1252 symbols. Any other character
   *  (e.g. the invisible U+2060 "word joiner" that WhatsApp/iMessage copy-paste adds, or an emoji)
   *  makes jsPDF fall back to a 2-byte encoding that spaces every letter of that line apart and
   *  runs it off the page. Strip invisible characters and swap anything unsupported for "?". */
  const pdfSafe = (text?: string): string => {
    if (!text) return ''
    const winAnsiExtras = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'
    return Array.from(
      text
        .replace(/[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, '')
        .replace(/[ -   　]/g, ' ')
    ).map((ch) => (ch.codePointAt(0)! <= 0xFF || winAnsiExtras.includes(ch) ? ch : '?')).join('')
  }

  /** Builds a one-page summary PDF for a single Email Logs row — everything used to build
   *  and send that email, plus what happened to it (delivery + engagement). Distinct from
   *  downloadPDF() above: that one produces a legal consent/signature certificate for a
   *  payment, this is just a record of one transactional email send.
   *  Styled as a formal letterhead document (real logo, business address block, bordered
   *  table, footer) since these get sent to banks — not just an internal admin readout. */
  const downloadEmailLogPDF = async (entry: any) => {
    try {
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })

      const primaryColor = [44, 160, 28] // #2ca01c
      const darkColor = [33, 37, 41]
      const grayColor = [108, 117, 125]
      const lightRowColor = [247, 248, 250]
      const ruleColor = [210, 214, 220]
      const typeColor = entry.type === 'reminder' ? [217, 119, 6] : entry.type === 'refund' ? [3, 105, 161] : entry.type === 'query' ? [147, 51, 234] : entry.type === 'survey' ? [79, 70, 229] : primaryColor
      const typeLabel = entry.type === 'reminder' ? 'REMINDER' : entry.type === 'refund' ? 'REFUND' : entry.type === 'query' ? 'QUERY' : entry.type === 'survey' ? 'SURVEY' : 'RECEIPT'

      // --- PAGE 1: THE EMAIL AS THE CUSTOMER RECEIVED IT ---
      // The record below becomes page 2. Fetched per row (never part of the list response).
      // Any failure here is non-fatal: the PDF falls back to the record alone, as before.
      try {
        const stored = localStorage.getItem('adminAuth')
        const passwordHash = stored ? JSON.parse(stored).passwordHash : ''
        const emailRes = await fetch(`/api/admin/email-logs/${entry._id}/html`, {
          headers: { 'Authorization': `Bearer ${passwordHash}` },
        })
        const emailData = emailRes.ok ? await emailRes.json() : null
        if (emailData?.html) {
          const { default: html2canvas } = await import('html2canvas')

          // Render in an off-screen iframe so the email's own CSS can't touch the admin page,
          // and the admin page's CSS can't touch the email.
          const frame = document.createElement('iframe')
          frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:660px;height:1000px;border:0;visibility:hidden'
          document.body.appendChild(frame)
          let emailImage: { dataUrl: string; width: number; height: number } | null = null
          try {
            await new Promise<void>((res) => {
              frame.onload = () => res()
              frame.srcdoc = emailData.html
            })
            const frameDoc = frame.contentDocument!
            // Wait for the logo/icons — capturing before they load would leave blank boxes.
            await Promise.race([
              Promise.all(Array.from(frameDoc.images).map((img) => img.complete ? Promise.resolve() : new Promise<void>((r) => { img.onload = () => r(); img.onerror = () => r() }))),
              new Promise((r) => setTimeout(r, 6000)),
            ])
            // foreignObject capture can't fetch external images, so inline them as data URLs first
            // (the hosted logo/icons allow cross-origin fetches). A failed one is just left alone.
            await Promise.all(Array.from(frameDoc.images).map(async (img) => {
              try {
                const blob = await (await fetch(img.src)).blob()
                img.src = await new Promise<string>((res, rej) => {
                  const reader = new FileReader()
                  reader.onload = () => res(reader.result as string)
                  reader.onerror = rej
                  reader.readAsDataURL(blob)
                })
                await img.decode().catch(() => {})
              } catch { /* keep the original src */ }
            }))
            frame.style.height = `${frameDoc.documentElement.scrollHeight}px`
            // foreignObjectRendering hands the drawing to the browser's own renderer. html2canvas'
            // default painter clips table-cell text in these emails (last "Order details" rows
            // and the legal paragraph came out half-cut).
            const emailHeight = frameDoc.documentElement.scrollHeight
            const canvas = await html2canvas(frameDoc.body, {
              scale: 2, useCORS: true, backgroundColor: '#f4f5f8',
              width: 660, height: emailHeight, windowWidth: 660, windowHeight: emailHeight,
              foreignObjectRendering: true,
            })
            // JPEG keeps the file small; an email screenshot has no transparency to preserve.
            emailImage = { dataUrl: canvas.toDataURL('image/jpeg', 0.92), width: canvas.width, height: canvas.height }
          } finally {
            document.body.removeChild(frame)
          }

          if (emailImage) {
            // Fit to one A4 page: full width if the email is short enough, otherwise scaled
            // down by height.
            const maxW = 190
            const maxH = 250
            const ratio = emailImage.height / emailImage.width
            let imgW = maxW
            let imgH = imgW * ratio
            if (imgH > maxH) { imgH = maxH; imgW = imgH / ratio }
            doc.addImage(emailImage.dataUrl, 'JPEG', (210 - imgW) / 2, 15, imgW, imgH)
            doc.addPage()
          }
        }
      } catch (emailErr) {
        console.error('[Email Log PDF] Could not add the email page, continuing without it:', emailErr)
      }

      // --- LETTERHEAD ---
      try {
        // The source file is 2560x656 — embedding it at that resolution directly (jsPDF
        // doesn't recompress) bloats the PDF to several MB for a logo that only ever
        // renders at 46mm wide. Redrawing it onto a small canvas first and re-encoding
        // from there keeps the file a normal size regardless of the source asset's size.
        const logoRes = await fetch('/quickbooks_logo.png')
        const logoBlob = await logoRes.blob()
        const logoImg = new Image()
        const objectUrl = URL.createObjectURL(logoBlob)
        await new Promise<void>((res, rej) => {
          logoImg.onload = () => res()
          logoImg.onerror = rej
          logoImg.src = objectUrl
        })
        const targetWidthPx = 600 // ~300dpi for a 46mm-wide print — plenty sharp, tiny file
        const targetHeightPx = Math.round(targetWidthPx * (logoImg.naturalHeight / logoImg.naturalWidth))
        const canvas = document.createElement('canvas')
        canvas.width = targetWidthPx
        canvas.height = targetHeightPx
        canvas.getContext('2d')!.drawImage(logoImg, 0, 0, targetWidthPx, targetHeightPx)
        const logoBase64 = canvas.toDataURL('image/png')
        URL.revokeObjectURL(objectUrl)

        const logoWidth = 46
        const logoHeight = logoWidth * (logoImg.naturalHeight / logoImg.naturalWidth)
        doc.addImage(logoBase64, 'PNG', 20, 13, logoWidth, logoHeight)
      } catch (logoErr) {
        // Non-fatal — a failed logo fetch should never block the document itself.
        console.error('[Email Log PDF] Logo load failed, falling back to text:', logoErr)
        doc.setFont('Helvetica', 'bold')
        doc.setFontSize(18)
        doc.setTextColor(darkColor[0], darkColor[1], darkColor[2])
        doc.text('QB ENTERPRISE', 20, 22)
      }

      doc.setFont('Helvetica', 'bold')
      doc.setFontSize(10)
      doc.setTextColor(darkColor[0], darkColor[1], darkColor[2])
      doc.text('QB Enterprise', 190, 15, { align: 'right' })
      doc.setFont('Helvetica', 'normal')
      doc.setFontSize(8)
      doc.setTextColor(grayColor[0], grayColor[1], grayColor[2])
      doc.text('4650 S Hampton Rd, Suite 102, Dallas, TX 75232', 190, 19.5, { align: 'right' })
      doc.text('contact@qbenterprise.us  ·  (888) 829-8848', 190, 23.5, { align: 'right' })

      doc.setDrawColor(ruleColor[0], ruleColor[1], ruleColor[2])
      doc.setLineWidth(0.5)
      doc.line(20, 32, 190, 32)

      doc.setFont('Helvetica', 'bold')
      doc.setFontSize(14)
      doc.setTextColor(darkColor[0], darkColor[1], darkColor[2])
      doc.text('EMAIL DELIVERY RECORD', 20, 41)

      doc.setFillColor(typeColor[0], typeColor[1], typeColor[2])
      doc.roundedRect(163, 35.5, 27, 7, 1.5, 1.5, 'F')
      doc.setFont('Helvetica', 'bold')
      doc.setFontSize(9)
      doc.setTextColor(255, 255, 255)
      doc.text(typeLabel, 176.5, 40.2, { align: 'center' })

      doc.setFont('Helvetica', 'normal')
      doc.setFontSize(8.5)
      doc.setTextColor(grayColor[0], grayColor[1], grayColor[2])
      const introLines = doc.splitTextToSize(
        entry.type === 'query' || entry.type === 'survey' ? 'This is a system-generated record confirming a message sent by QB Enterprise, with its delivery and engagement history.' : 'This is a system-generated record confirming an email notification sent by QB Enterprise regarding the transaction referenced below.',
        170
      )
      doc.text(introLines, 20, 47)

      // --- DETAILS TABLE ---
      const sentAtStr = entry.sentAt
        ? new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
          }).format(new Date(entry.sentAt)) + ' EST'
        : 'N/A'

      const amountStr = entry.amountUSD !== undefined && entry.amountUSD !== null
        ? `$${Number(entry.amountUSD).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : undefined

      const fmtEst = (d?: string | Date) => d
        ? new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
          }).format(new Date(d)) + ' EST'
        : undefined

      const rows: [string, string | undefined][] = [
        ['Sent at', sentAtStr],
        ['Subject', entry.subject],
        ...(entry.messageBody ? [['Message', entry.messageBody] as [string, string]] : []),
        ['Recipient email', entry.toEmail],
        ['Customer name', entry.customerName],
        ...(entry.type === 'query' || entry.type === 'survey' ? [] : [
          ['Order ID', entry.orderId],
          ['Plan details', entry.planDetails],
          ['Amount (USD)', amountStr],
        ] as [string, string | undefined][]),
        ['Trigger', entry.trigger],
        ['Provider', entry.provider],
        ['Delivery status', entry.deliveryStatus],
        ...(entry.deliveryDetail ? [['Delivery detail', entry.deliveryDetail] as [string, string]] : []),
        ['Delivery status updated', fmtEst(entry.statusUpdatedAt)],
        ['Opened', entry.openedAt ? `Yes — first opened ${fmtEst(entry.openedAt)}` : 'No open recorded'],
        ['Times opened', entry.openedAt ? String(entry.openCount || 1) : '0'],
        ['Link clicked', entry.clickedAt ? `Yes — first clicked ${fmtEst(entry.clickedAt)}` : 'No click recorded'],
        ['Times clicked', entry.clickedAt ? String(entry.clickCount || 1) : '0'],
        ...(entry.lastClickedUrl ? [['Last link clicked', entry.lastClickedUrl] as [string, string]] : []),
        ['Record ID', entry._id],
      ]

      let cursorY = 47 + introLines.length * 4 + 6
      const tableLeft = 20
      const tableRight = 190
      const tableWidth = tableRight - tableLeft
      const labelX = tableLeft + 4
      const valueX = 74
      const valueWidth = tableRight - valueX - 4
      const bottomMargin = 270

      doc.setFontSize(9.5)
      rows.forEach(([label, value], idx) => {
        const lines = doc.splitTextToSize(pdfSafe(value) || 'Not provided', valueWidth)
        const rowHeight = Math.max(lines.length * 4.6, 7.5) + 2.5

        if (cursorY + rowHeight > bottomMargin) {
          doc.addPage()
          cursorY = 20
        }

        if (idx % 2 === 0) {
          doc.setFillColor(lightRowColor[0], lightRowColor[1], lightRowColor[2])
          doc.rect(tableLeft, cursorY - 5, tableWidth, rowHeight, 'F')
        }

        doc.setFont('Helvetica', 'bold')
        doc.setTextColor(darkColor[0], darkColor[1], darkColor[2])
        doc.text(label.toUpperCase(), labelX, cursorY)

        doc.setFont('Helvetica', 'normal')
        doc.setTextColor(value ? darkColor[0] : 170, value ? darkColor[1] : 170, value ? darkColor[2] : 170)
        doc.text(lines, valueX, cursorY)

        cursorY += rowHeight
      })

      doc.setDrawColor(ruleColor[0], ruleColor[1], ruleColor[2])
      doc.line(tableLeft, cursorY, tableRight, cursorY)

      // --- ACTIVITY LOG ---
      // Built from two sources: the email log's own lifecycle timestamps (sentAt,
      // statusUpdatedAt, openedAt, clickedAt) below, plus real tracked payment-link activity
      // (link opens, payment outcome) fetched further down and merged in — the same
      // underlying data the Consent Logs "Activity Session Timeline" shows.
      const activityEvents: { at: Date; label: string }[] = []
      if (entry.sentAt) {
        activityEvents.push({ at: new Date(entry.sentAt), label: `Email sent${entry.provider ? ` via ${String(entry.provider).toUpperCase()}` : ''}` })
      }
      if (entry.statusUpdatedAt && entry.deliveryStatus) {
        activityEvents.push({
          at: new Date(entry.statusUpdatedAt),
          label: `Delivery status: ${String(entry.deliveryStatus).toUpperCase()}`,
        })
      }
      if (entry.openedAt) {
        activityEvents.push({ at: new Date(entry.openedAt), label: `Opened${entry.openCount ? ` (${entry.openCount} total open${entry.openCount === 1 ? '' : 's'})` : ''}` })
      }
      if (entry.clickedAt) {
        activityEvents.push({
          at: new Date(entry.clickedAt),
          label: `Clicked${entry.clickCount ? ` (${entry.clickCount} total click${entry.clickCount === 1 ? '' : 's'})` : ''}`,
        })
      }

      // Real tracked activity — payment-link opens and the order's actual payment outcome —
      // same underlying data as the Consent Logs "Activity Session Timeline". Fetched
      // separately since an email log row doesn't itself carry this; never fatal to the PDF
      // if it fails, since it's supplementary to the fields already gathered above.
      try {
        const stored = localStorage.getItem('adminAuth')
        const passwordHash = stored ? JSON.parse(stored).passwordHash : ''
        const activityParams = new URLSearchParams()
        if (entry.toEmail) activityParams.set('toEmail', entry.toEmail)
        if (entry.orderId) activityParams.set('orderId', entry.orderId)
        if (entry.amountUSD !== undefined && entry.amountUSD !== null) activityParams.set('amountUSD', String(entry.amountUSD))

        const activityRes = await fetch(`/api/admin/email-log-activity?${activityParams}`, {
          headers: { 'Authorization': `Bearer ${passwordHash}` },
        })

        if (activityRes.ok) {
          const activityData = await activityRes.json()

          for (const evt of activityData.events || []) {
            const label = evt.event === 'link_opened' ? 'Payment link opened'
              : evt.event === 'email_entered' ? 'Entered email on payment page'
              : formatEventLabel(evt.event)
            activityEvents.push({ at: new Date(evt.timestamp), label })
          }

          const order = activityData.order
          if (order?.status === 'Completed' && order.paidAt) {
            activityEvents.push({
              at: new Date(order.paidAt),
              label: `Payment completed${order.fsOrderReference ? ` — Ref: ${order.fsOrderReference}` : ''}`,
            })
          } else if (order?.status === 'Failed' && (order.updatedAt || order.paidAt)) {
            activityEvents.push({ at: new Date(order.updatedAt || order.paidAt), label: 'Payment failed' })
          }
        }
      } catch (activityErr) {
        console.error('[Email Log PDF] Activity fetch failed (non-fatal):', activityErr)
      }

      activityEvents.sort((a, b) => a.at.getTime() - b.at.getTime())

      if (activityEvents.length > 0) {
        cursorY += 9
        if (cursorY > bottomMargin) {
          doc.addPage()
          cursorY = 20
        }

        doc.setFont('Helvetica', 'bold')
        doc.setFontSize(11)
        doc.setTextColor(darkColor[0], darkColor[1], darkColor[2])
        doc.text('ACTIVITY LOG', tableLeft, cursorY)
        cursorY += 7

        const logTimeX = labelX
        const logLabelX = tableLeft + 58
        const logLabelWidth = tableRight - logLabelX - 4

        doc.setFontSize(9)
        activityEvents.forEach((evt, idx) => {
          const timeStr = new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
          }).format(evt.at) + ' EST'
          const lines = doc.splitTextToSize(evt.label, logLabelWidth)
          const rowHeight = Math.max(lines.length * 4.6, 7.5) + 2.5

          if (cursorY + rowHeight > bottomMargin) {
            doc.addPage()
            cursorY = 20
          }

          if (idx % 2 === 0) {
            doc.setFillColor(lightRowColor[0], lightRowColor[1], lightRowColor[2])
            doc.rect(tableLeft, cursorY - 5, tableWidth, rowHeight, 'F')
          }

          doc.setFont('Helvetica', 'bold')
          doc.setTextColor(darkColor[0], darkColor[1], darkColor[2])
          doc.text(timeStr, logTimeX, cursorY)

          doc.setFont('Helvetica', 'normal')
          doc.text(lines, logLabelX, cursorY)

          cursorY += rowHeight
        })

        doc.setDrawColor(ruleColor[0], ruleColor[1], ruleColor[2])
        doc.line(tableLeft, cursorY, tableRight, cursorY)
      }

      // --- FOOTER ---
      doc.setFont('Helvetica', 'normal')
      doc.setFontSize(7.5)
      doc.setTextColor(grayColor[0], grayColor[1], grayColor[2])
      doc.text('QB Enterprise  ·  4650 S Hampton Rd, Suite 102, Dallas, TX 75232  ·  contact@qbenterprise.us  ·  (888) 829-8848', 105, 283, { align: 'center' })
      doc.text(`System-generated record — no signature required. Generated ${new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })} EST.`, 105, 287, { align: 'center' })

      const safeName = (entry.customerName || entry.toEmail || 'email').replace(/[^a-z0-9]+/gi, '_')
      const dateSuffix = entry.sentAt && !isNaN(new Date(entry.sentAt).getTime())
        ? `_${new Date(entry.sentAt).toISOString().slice(0, 10)}`
        : ''
      doc.save(`Email_${typeLabel}_${safeName}${dateSuffix}.pdf`)
      toast.success('PDF downloaded!')
    } catch (err) {
      console.error(err)
      toast.error('Failed to generate PDF')
    }
  }

  const TEST_EMAILS = ['info@qualitybusinesstech.us', 'nick.powerjobs@gmail.com', 'contact@qbenterprise.us'].map(e => e.toLowerCase())

  // Hoisted out of the filter loop below — constructing a fresh Intl.DateTimeFormat per row
  // across thousands of consent logs is measurably slower than reusing one instance.
  const estDateKeyFormatter = useMemo(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }), [])

  const displayedLogs = logs.filter(log => {
    // 1. Basic Mode
    const isTestRecord = (
      (log.email && TEST_EMAILS.includes(log.email.toLowerCase())) ||
      (log.fsOrderReference && log.fsOrderReference.includes('MOCK')) ||
      (log.fsOrderId && log.fsOrderId.includes('MOCK'))
    );

    if (filterMode === 'Test') {
      if (!isTestRecord) return false;
    } else {
      if (isTestRecord) return false;
    }
    
    // 2. Gateway Filter
    if (advGateway === 'Whop') {
      if (log.paymentGateway !== 'Whop' && log.gateway !== 'Whop' && !log.whopSessionId) return false;
    } else if (advGateway === 'Authorize.net') {
      if (log.paymentGateway !== 'Authorize.net' && log.gateway !== 'Authorize.net' && !log.fsOrderReference) return false;
    } else if (advGateway === 'Online Payment') {
      if (log.paymentGateway !== 'Online Payment') return false;
    } else if (advGateway === 'Stripe') {
      if (log.paymentGateway !== 'Stripe' && !log.stripeSessionId) return false;
    } else if (advGateway === 'Shopify') {
      if (log.paymentGateway !== 'Shopify' && log.gateway !== 'Shopify') return false;
    } else if (advGateway === 'Shopify Subscription') {
      if (log.paymentGateway !== 'Shopify Subscription' && log.gateway !== 'Shopify Subscription') return false;
    }
    
    // 3. Status Filter
    if (advStatus !== 'All' && log.status !== advStatus) return false;
    
    // 4. Amount Filter
    if (advAmount !== 'All' && log.amountUSD) {
      if (advAmount === '<50' && log.amountUSD >= 50) return false;
      if (advAmount === '50-500' && (log.amountUSD < 50 || log.amountUSD > 500)) return false;
      if (advAmount === '>500' && log.amountUSD <= 500) return false;
    }
    
    // 5. Date Range Filter (compared as America/New_York calendar days, matching how the
    //    date is displayed elsewhere on this row)
    if (advDateFrom || advDateTo) {
      if (!log.agreedTimestamp) return false;
      const logDateKey = estDateKeyFormatter.format(new Date(log.agreedTimestamp));
      if (advDateFrom && logDateKey < advDateFrom) return false;
      if (advDateTo && logDateKey > advDateTo) return false;
    }

    // 6. Search Query
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      const searchableString = `
        ${log.firstName || ''} ${log.lastName || ''} 
        ${log.email || ''} 
        ${log.planDetails || ''} 
        ${log.ipAddress || ''}
        ${log.agreedTimestamp ? formatDateMMDDYYYY(log.agreedTimestamp, 'America/New_York') : ''}
      `.toLowerCase();
      
      const queryParts = query.split(/\s+/).filter(Boolean);
      if (!queryParts.every(part => searchableString.includes(part))) return false;
    }
    
    return true;
  });

  // Pagination calculations
  const totalPages = Math.ceil(displayedLogs.length / logsPerPage)
  const indexOfLastLog = currentPage * logsPerPage
  const indexOfFirstLog = indexOfLastLog - logsPerPage
  const currentLogs = displayedLogs.slice(indexOfFirstLog, indexOfLastLog)

  return (
    <div className="min-h-screen bg-zinc-50/50 py-6 md:py-10 text-zinc-950 font-sans antialiased">
      <div className="max-w-7xl mx-auto px-4 sm:px-6">
        
        {/* Shadcn style Title Header */}
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center justify-between pb-6 mb-8 border-b border-zinc-200">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-zinc-900 flex items-center gap-2">
              Admin Dashboard
            </h1>
            <p className="text-sm text-zinc-500 mt-1 font-normal">Generate invoice payment links and view electronic signature audits.</p>
          </div>

          {/* Segmented tab controller. Labels are deliberately short so all 7 tabs fit on one row
              on desktop with no scrolling; on phones the row wraps into a 4 + 3 grid (each button
              flex-grows to fill its row) instead of scrolling sideways. Full names live in the
              title attribute. Surveys is a real route (/admin/surveys) rather than a ?tab= value —
              it has its own data-fetching lifecycle that doesn't fit this page's shared state. */}
          <div className="w-full lg:w-auto">
            <div className="flex flex-wrap md:inline-flex md:flex-nowrap items-center gap-1 rounded-lg bg-zinc-100 p-1 text-zinc-500 border border-zinc-200/50 font-medium">
              {([
                { key: 'create', label: 'Links', title: 'Payment Links', icon: <LinkIcon size={14} /> },
                { key: 'logs', label: 'Consent', title: 'Consent Logs', icon: <ShieldCheck size={14} className="text-[#2ca01c]" /> },
                { key: 'email', label: 'Send', title: 'Send Email', icon: <Mail size={14} className="text-[#2ca01c]" /> },
                { key: 'sentEmails', label: 'Logs', title: 'Email Logs', icon: <MailWarning size={14} className="text-[#2ca01c]" /> },
                { key: 'bulk', label: 'Bulk', title: 'Bulk Email', icon: <Users size={14} className="text-[#2ca01c]" /> },
                { key: 'surveys', label: 'Surveys', title: 'Surveys', icon: <MessageSquare size={14} className="text-[#2ca01c]" />, href: '/admin/surveys' },
                { key: 'settings', label: 'Settings', title: 'Settings', icon: <SettingsIcon size={14} className="text-[#2ca01c]" /> },
              ] as { key: string; label: string; title: string; icon: React.ReactNode; href?: string }[]).map((tab) => {
                const base = 'inline-flex basis-[calc(25%-4px)] grow md:basis-auto md:grow-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 sm:px-3.5 py-2 md:py-1.5 text-xs md:text-sm font-semibold transition-all cursor-pointer select-none'
                const active = 'bg-white text-zinc-950 shadow-sm'
                const idle = 'hover:text-zinc-900 text-zinc-500'
                if (tab.href) {
                  return (
                    <NextLink key={tab.key} href={tab.href} title={tab.title} className={`${base} ${idle}`}>
                      {tab.icon}
                      {tab.label}
                    </NextLink>
                  )
                }
                return (
                  <button
                    key={tab.key}
                    onClick={() => setActiveTab(tab.key as 'create' | 'logs' | 'email' | 'sentEmails' | 'bulk' | 'settings')}
                    title={tab.title}
                    className={`${base} ${activeTab === tab.key ? active : idle}`}
                  >
                    {tab.icon}
                    {tab.label}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        {/* Tab 1: Configure & Create Payment Link */}
        {activeTab === 'create' && (
          <>
          <div className="grid lg:grid-cols-12 gap-8 items-start">

            {/* Left Column: Form Configuration Card */}
            <div className="lg:col-span-7 bg-white border border-zinc-200 rounded-xl shadow-xs p-6 md:p-8 space-y-6">
              
              {/* Payment Gateway Toggle */}
              <div className="bg-zinc-50 rounded-lg p-4 border border-zinc-200">
                <label className="block mb-2 font-medium text-xs text-zinc-500 uppercase tracking-wider">Payment Gateway</label>
                <div className="flex bg-white rounded-md border border-zinc-200 p-1">

                  <button
                    onClick={() => {
                      setSelectedGateway('authorize')
                      setPaymentLink('')
                    }}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors ${selectedGateway === 'authorize' ? 'bg-[#0075ff] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Authorize.net
                  </button>
                  <button
                    onClick={() => {
                      setSelectedGateway('online')
                      setPaymentLink('')
                    }}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors ${selectedGateway === 'online' ? 'bg-[#7c3aed] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Online Payment
                  </button>
                  {/* STRIPE CURRENTLY DISABLED
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedGateway('stripe')
                      setPaymentLink('')
                    }}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors ${selectedGateway === 'stripe' ? 'bg-[#635bff] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Stripe
                  </button>
                  */}
                  {/* MOR.AI CURRENTLY DISABLED — no mor_live_... key yet, only a sandbox key
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedGateway('mor')
                      setPaymentLink('')
                    }}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors ${selectedGateway === 'mor' ? 'bg-[#111827] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    MOR.AI
                  </button>
                  */}
                  {/* ANTOM CURRENTLY DISABLED — merchant account not yet cleared for card processing
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedGateway('antom')
                      setPaymentLink('')
                    }}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors ${selectedGateway === 'antom' ? 'bg-[#1a73e8] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Antom
                  </button>
                  */}
                  {/* SHOPIFY CURRENTLY DISABLED — temporarily off as a payment gateway for new
                      links (2026-10-16). Shopify Subscription is unaffected.
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedGateway('shopify')
                      setPaymentLink('')
                    }}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors ${selectedGateway === 'shopify' ? 'bg-[#95BF47] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Shopify
                  </button>
                  */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedGateway('paydollar')
                      setPaymentLink('')
                    }}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors ${selectedGateway === 'paydollar' ? 'bg-[#e4002b] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    PayDollar
                  </button>
                </div>
              </div>

              <div>
                <h2 className="text-base font-semibold text-zinc-900 flex items-center gap-2">
                  <Layers size={16} className="text-zinc-400" />
                  Configure Invoice Tiers
                </h2>
                <p className="text-xs text-zinc-500 mt-0.5">Define user counts, editions, and pricing rules.</p>
              </div>
              
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 border-t pt-5 border-zinc-100">
                <div>
                  <label className="block mb-1.5 font-medium text-xs text-zinc-500">QuickBooks Edition</label>
                  <select
                    value={selectedEdition}
                    onChange={(e) => {
                      setSelectedEdition(e.target.value)
                      setPaymentLink('')
                    }}
                    className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c] cursor-pointer"
                  >
                    <optgroup label="QuickBooks Enterprise">
                      {editions.map((e) => (
                        <option key={e.value} value={e.value}>
                          {e.value === 'whop' ? 'QuickBooks Enterprise 24.0 Whop' : `QuickBooks Enterprise 24.0 ${e.name}`}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Custom Products">
                      {customProducts.map((e) => (
                        <option key={e.value} value={e.value}>
                          {e.name}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </div>

                {['silver', 'gold', 'platinum', 'diamond', 'fsp', 'whop'].includes(selectedEdition) && (
                  <div>
                    <label className="block mb-1.5 font-medium text-xs text-zinc-500">Number of Users</label>
                    <input
                      type="number"
                      min="1"
                      value={users}
                      onChange={(e) => {
                         setUsers(Math.max(1, parseInt(e.target.value) || 1))
                         setPaymentLink('')
                       }}
                      className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c]"
                    />
                  </div>
                )}
              </div>

              {['silver', 'gold', 'platinum', 'diamond', 'fsp', 'whop'].includes(selectedEdition) && (
                <div>
                  <label className="block mb-1.5 font-medium text-xs text-zinc-500">Contract Period</label>
                  <select
                    value={selectedYears}
                    onChange={(e) => {
                      setSelectedYears(parseInt(e.target.value))
                      setPaymentLink('')
                    }}
                    className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c] cursor-pointer"
                  >
                    {yearOptions.map((y) => (
                      <option key={y.value} value={y.value}>{y.label}</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block mb-1.5 font-semibold text-xs text-zinc-900">Price ($)</label>
                <input
                  type="number"
                  min="0"
                  placeholder="e.g. 3500"
                  value={totalPrice}
                  onChange={(e) => {
                    setTotalPrice(e.target.value)
                    setPaymentLink('')
                  }}
                  className="flex h-10 w-full rounded-md border border-[#2ca01c] bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 font-semibold"
                />
              </div>

              <div className="border-t border-zinc-100 pt-5">
                <label className="block mb-1.5 font-medium text-xs text-zinc-400">Discount ($) <span className="text-[10px] text-zinc-400 italic font-normal">(Optional secondary override)</span></label>
                <input
                  type="number"
                  min="0"
                  placeholder="e.g. 500"
                  value={discountAmount}
                  onChange={(e) => {
                    const value = e.target.value
                    const discount = parseFloat(value) || 0
                    const price = parseFloat(totalPrice) || 0

                    if (discount > price) {
                      toast.error('Discount cannot be greater than total price!')
                      return
                    }

                    setDiscountAmount(value)
                    setPaymentLink('')
                  }}
                  className="flex h-10 w-full rounded-md border border-zinc-200 bg-zinc-50/50 px-3 py-2 text-sm text-zinc-500 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-zinc-200 focus:border-zinc-300"
                />
              </div>
            </div>

            {/* Right Column: Dynamic Preview + Shadcn Button Card */}
            <div className="lg:col-span-5 space-y-6">
              
              {/* Order Invoice Card */}
              <div className="bg-white border border-zinc-200 rounded-xl shadow-xs p-6 space-y-4">
                <h3 className="text-sm font-semibold text-zinc-900 uppercase tracking-wider">Summary Preview</h3>
                
                <div className="space-y-3 text-xs border-t pt-3 border-zinc-100 font-medium">
                  <div className="flex justify-between text-zinc-500">
                    <span>Edition:</span>
                    <span className="text-zinc-900 font-semibold">
                      {['a','b','c','d','e','f','g','h','i','j','k','l','m'].includes(selectedEdition) 
                        ? customProducts.find(c => c.value === selectedEdition)?.name 
                        : `24.0 ${selectedEdition === 'whop' ? 'Whop' : selectedEdition.charAt(0).toUpperCase() + selectedEdition.slice(1)}`
                      }
                    </span>
                  </div>
                  {['silver', 'gold', 'platinum', 'diamond', 'fsp', 'whop'].includes(selectedEdition) && (
                    <>
                      <div className="flex justify-between text-zinc-500">
                        <span>User Count:</span>
                        <span className="text-zinc-900 font-semibold">{users} {users === 1 ? 'User' : 'Users'}</span>
                      </div>
                      <div className="flex justify-between text-zinc-500">
                        <span>Subscription Term:</span>
                        <span className="text-zinc-900 font-semibold">{selectedYears} {selectedYears === 1 ? 'Year' : 'Years'}</span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between text-zinc-500">
                    <span>Base Amount:</span>
                    <span className="text-zinc-900 font-semibold">${parseFloat(totalPrice || '0').toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                  </div>
                  {parseFloat(discountAmount) > 0 && (
                    <div className="flex justify-between text-zinc-500">
                      <span>Discount Override:</span>
                      <span className="text-red-500 font-semibold">-${parseFloat(discountAmount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-center font-bold text-sm text-zinc-900 mt-4 pt-4 border-t border-zinc-100">
                    <span>Total Price:</span>
                    <span className="text-[#2ca01c] text-lg font-extrabold">${calculateTotal().toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                  </div>
                </div>
              </div>

              {/* Action Button Card */}
              <div className="bg-white border border-zinc-200 rounded-xl shadow-xs p-6 space-y-4">
                <h3 className="text-sm font-semibold text-zinc-900 uppercase tracking-wider">Generate Link</h3>
                
                {paymentLink ? (
                  <div className="space-y-4">
                    <div className="bg-zinc-50 border border-zinc-200 p-3 rounded-lg text-xs font-mono font-medium text-zinc-700 break-all select-all select-none">
                      {paymentLink}
                    </div>
                    
                    <button
                      onClick={handleCopyLink}
                      className="w-full flex items-center justify-center gap-2 py-2.5 bg-zinc-900 hover:bg-zinc-800 text-zinc-50 font-bold rounded-lg text-xs transition-all cursor-pointer shadow-sm shadow-zinc-950/10"
                    >
                      {copiedLink ? <Check size={14} /> : <Copy size={14} />}
                      {copiedLink ? 'Copied!' : 'Copy to Clipboard'}
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={generatePaymentLink}
                    disabled={!totalPrice || parseFloat(discountAmount) > parseFloat(totalPrice)}
                    className="w-full py-2.5 bg-zinc-900 hover:bg-zinc-800 disabled:bg-zinc-100 text-white disabled:text-zinc-400 font-semibold rounded-lg text-xs transition-all cursor-pointer shadow-sm disabled:cursor-not-allowed border border-zinc-950/10"
                  >
                    Generate Payment Link
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Temporarily disabled (Shopify subscriptions are off, same as the Shopify gateway pickers):
              Separate Section: QuickBooks Payroll Recurring Subscription Links
          <div className="bg-white border border-zinc-200 rounded-xl shadow-xs p-6 md:p-8 mt-8">
            <div className="mb-5">
              <h3 className="font-semibold text-lg text-zinc-900">QuickBooks Payroll — Subscription Links</h3>
              <p className="text-xs text-zinc-500 mt-0.5">
                Fixed monthly recurring plans, billed automatically through Shopify. Same flow as other payment links (login → order summary → checkout), redirecting to a real Shopify recurring checkout.
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {PAYROLL_SUBSCRIPTION_TIERS.map((tier) => (
                <button
                  key={tier}
                  onClick={() => copySubscriptionLink(tier)}
                  className="flex flex-col items-center justify-center gap-1.5 py-4 px-3 bg-zinc-50 hover:bg-zinc-100 border border-zinc-200 rounded-lg transition-all cursor-pointer text-center"
                >
                  <span className="text-base font-extrabold text-zinc-900">${tier.toFixed(2)}</span>
                  <span className="text-[10px] text-zinc-500 font-medium uppercase tracking-wider">per month</span>
                  <span className="flex items-center gap-1 text-[11px] font-semibold text-[#2ca01c] mt-1">
                    {copiedSubTier === tier ? <><Check size={12} /> Copied!</> : <><Copy size={12} /> Copy Link</>}
                  </span>
                </button>
              ))}
            </div>
          </div>
          */}
          </>
        )}

        {/* Tab 2: Compliance T&C Logs */}
        {activeTab === 'logs' && (
          <div className="bg-white border border-zinc-200 rounded-xl shadow-xs p-4 md:p-6 space-y-6">
            
            {/* Header controls bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="font-semibold text-lg text-zinc-900">Signed Consent Certificates</h3>
                <p className="text-xs text-zinc-500 mt-0.5">Compliance records of B2B terms signatures logged in MongoDB.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto font-medium">
                <button
                  onClick={() => setFilterMode('All')}
                  className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 border font-semibold rounded-lg text-xs cursor-pointer transition-colors shadow-xs ${filterMode === 'All' ? 'bg-[#2ca01c] text-white border-[#2ca01c]' : 'border-zinc-200 hover:bg-zinc-50 text-zinc-700'}`}
                >
                  <Filter size={12} />
                  All Transactions
                </button>
                <button
                  onClick={() => setFilterMode('Test')}
                  className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 border font-semibold rounded-lg text-xs cursor-pointer transition-colors shadow-xs ${filterMode === 'Test' ? 'bg-amber-100 text-amber-700 border-amber-200' : 'border-zinc-200 hover:bg-zinc-50 text-zinc-700'}`}
                >
                  <Filter size={12} />
                  Test Transactions
                </button>
                {process.env.NODE_ENV === 'development' && (
                  <button
                    onClick={handleSimulatePayment}
                    disabled={isSimulating}
                    className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 bg-zinc-900 hover:bg-zinc-800 text-zinc-50 font-semibold rounded-lg text-xs cursor-pointer disabled:opacity-50 shadow-xs border border-zinc-950/10"
                  >
                    <RefreshCw size={12} className={isSimulating ? 'animate-spin' : ''} />
                    {isSimulating ? 'Simulating...' : 'Simulate Payment'}
                  </button>
                )}
                <button
                  onClick={fetchLogs}
                  disabled={isLoadingLogs}
                  className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 border border-zinc-200 hover:bg-zinc-50 text-zinc-700 font-semibold rounded-lg text-xs cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={12} className={isLoadingLogs ? 'animate-spin' : ''} />
                  Refresh
                </button>
              </div>
            </div>
            
            {/* Advanced Filters Bar */}
            <div className="flex flex-wrap items-center gap-3 p-3 bg-zinc-50/80 border border-zinc-100 rounded-lg text-xs">
              <span className="font-semibold text-zinc-500 mr-2 uppercase tracking-wider text-[10px]">Filters:</span>
              
              <div className="relative flex-1 min-w-[200px] max-w-sm">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <Search size={14} className="text-zinc-400" />
                </div>
                <input
                  type="text"
                  placeholder="Search name, email, plan, date..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9 pr-3 py-1.5 w-full border border-zinc-200 rounded-md bg-white text-zinc-700 focus:outline-none focus:ring-2 focus:ring-zinc-900/20 font-medium placeholder:text-zinc-400 placeholder:font-normal"
                />
              </div>

              <select 
                value={advGateway}
                onChange={(e) => setAdvGateway(e.target.value)}
                className="px-3 py-1.5 border border-zinc-200 rounded-md bg-white text-zinc-700 focus:outline-none focus:ring-2 focus:ring-zinc-900/20 font-medium cursor-pointer"
              >
                <option value="All">All Gateways</option>
                <option value="Whop">Whop Only</option>
                <option value="Authorize.net">Authorize.net Only</option>
                <option value="Online Payment">Online Payment Only</option>
                <option value="Stripe">Stripe Only</option>
                <option value="Shopify">Shopify Only</option>
                <option value="Shopify Subscription">Shopify Subscription Only</option>
              </select>
              
              <select 
                value={advStatus}
                onChange={(e) => setAdvStatus(e.target.value)}
                className="px-3 py-1.5 border border-zinc-200 rounded-md bg-white text-zinc-700 focus:outline-none focus:ring-2 focus:ring-zinc-900/20 font-medium cursor-pointer"
              >
                <option value="All">All Statuses</option>
                <option value="Completed">Completed Only</option>
                <option value="Pending">Pending Only</option>
                <option value="Failed">Failed Only</option>
              </select>
              
              <select
                value={advAmount}
                onChange={(e) => setAdvAmount(e.target.value)}
                className="px-3 py-1.5 border border-zinc-200 rounded-md bg-white text-zinc-700 focus:outline-none focus:ring-2 focus:ring-zinc-900/20 font-medium cursor-pointer"
              >
                <option value="All">All Amounts</option>
                <option value="<50">Under $50</option>
                <option value="50-500">$50 to $500</option>
                <option value=">500">Over $500</option>
              </select>

              <div className="flex items-center gap-1">
                <DateFilterInput
                  value={advDateFrom}
                  onChange={setAdvDateFrom}
                  maxIso={advDateTo || getTodayDateString('America/New_York')}
                  className="px-2 py-1.5 border border-zinc-200 rounded-md bg-white text-zinc-700 focus:outline-none focus:ring-2 focus:ring-zinc-900/20 font-medium w-[100px]"
                />
                <span className="text-zinc-400 text-[10px]">to</span>
                <DateFilterInput
                  value={advDateTo}
                  onChange={setAdvDateTo}
                  maxIso={getTodayDateString('America/New_York')}
                  className="px-2 py-1.5 border border-zinc-200 rounded-md bg-white text-zinc-700 focus:outline-none focus:ring-2 focus:ring-zinc-900/20 font-medium w-[100px]"
                />
              </div>

              <select
                value={logsPerPage}
                onChange={(e) => setLogsPerPage(Number(e.target.value))}
                className="px-3 py-1.5 border border-zinc-200 rounded-md bg-white text-zinc-700 focus:outline-none focus:ring-2 focus:ring-zinc-900/20 font-medium cursor-pointer"
              >
                <option value={5}>5 / page</option>
                <option value={10}>10 / page</option>
                <option value={20}>20 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
              </select>
            </div>

            {isLoadingLogs ? (
              <div className="py-24 flex flex-col items-center justify-center">
                <div className="w-6 h-6 border-2 border-zinc-900 border-t-transparent rounded-full animate-spin"></div>
                <p className="mt-4 text-xs text-zinc-500 font-medium tracking-wide">Retrieving logs from database...</p>
              </div>
            ) : logs.length === 0 ? (
              <div className="py-20 text-center border border-dashed border-zinc-200 rounded-xl bg-zinc-50/50">
                <AlertCircle className="mx-auto text-zinc-400 mb-3" size={32} />
                <h4 className="font-semibold text-zinc-800 text-sm">No Logs Registered</h4>
                <p className="text-xs text-zinc-500 max-w-xs mx-auto mt-1.5 px-4">Once B2B invoices are paid and customer signatures are verified, compliance logs will appear here.</p>
              </div>
            ) : (
              <>
                {/* Desktop and Tablet View (Classic Clean Shadcn Table) */}
                <div className="hidden lg:block overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-zinc-200 text-zinc-400 font-semibold uppercase text-[10px] tracking-wider bg-zinc-50/50">
                        <th className="py-3.5 px-4 font-bold">Date & Time</th>
                        <th className="py-3.5 px-4 font-bold">Client Profile</th>
                        <th className="py-3.5 px-4 font-bold">Product & Amount</th>
                        <th className="py-3.5 px-4 font-bold">Status</th>
                        <th className="py-3.5 px-4 text-center font-bold">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 text-zinc-800">
                      {currentLogs.map((log) => {
                        if (log.logType === 'user_session') {
                          return (
                            <tr key={log._id} className="hover:bg-blue-50/50 transition-colors bg-blue-50/20">
                              <td className="py-4 px-4 align-top whitespace-nowrap">
                                <span className="font-bold text-zinc-900 block">
                                  {formatDateMMDDYYYY(log.agreedTimestamp, 'America/New_York')}
                                </span>
                                <span className="text-zinc-500 block text-[10px] mt-0.5">
                                  {new Date(log.agreedTimestamp).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', second: '2-digit' })} EST
                                </span>
                              </td>
                              <td className="py-4 px-4 align-top">
                                <div className="font-semibold text-blue-700 text-sm flex items-center gap-1.5">
                                  <Eye size={14} /> Activity Session
                                </div>
                                {log.email && <div className="text-zinc-900 font-medium mt-2">{log.email}</div>}
                                <div className="text-[10px] text-zinc-400 mt-1 font-medium">IP: {log.ipAddress}</div>
                                {log.paymentId && <div className="text-[10px] text-zinc-400 mt-0.5 font-medium mb-1">ID: {log.paymentId}</div>}
                                
                                {log.paymentGateway === 'Authorize.net' && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-blue-50 text-blue-700 border border-blue-200 mt-1">
                                    AUTH.NET
                                  </span>
                                )}
                                {log.paymentGateway === 'Stripe' && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 mt-1">
                                    STRIPE
                                  </span>
                                )}
                                {log.paymentGateway === 'Online Payment' && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-violet-50 text-violet-700 border border-violet-200 mt-1">
                                    MANUAL
                                  </span>
                                )}
                                {log.paymentGateway === 'Shopify' && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-green-50 text-green-700 border border-green-200 mt-1">
                                    SHOPIFY
                                  </span>
                                )}
                                {log.paymentGateway === 'Shopify Subscription' && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 mt-1">
                                    SUBSCRIPTION
                                  </span>
                                )}
                              </td>
                              <td className="py-4 px-4 align-top">
                                {log.amount ? (
                                  <div className="font-extrabold text-zinc-600 text-sm">${Number(log.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                                ) : (
                                  <div className="font-extrabold text-zinc-400 text-sm">--</div>
                                )}
                                {log.planDetails && <div className="text-[10px] text-zinc-500 mt-1.5 leading-relaxed max-w-xs font-medium bg-white p-1.5 rounded-lg border border-zinc-100">{log.planDetails}</div>}
                              </td>
                              <td className="py-4 px-4 align-top">
                                <div className="flex flex-col gap-1.5 bg-zinc-50/50 p-2 rounded-lg border border-zinc-100">
                                  <span className="text-[11px] font-bold text-zinc-700">
                                    {log.events?.length || 0} Interaction{(log.events?.length !== 1) && 's'}
                                  </span>
                                  <span className="text-[10px] text-zinc-500">
                                    Latest:{' '}
                                    <span className="font-bold text-blue-700 uppercase tracking-wider">
                                      {log.events && log.events.length > 0
                                        ? formatEventLabel(log.events[log.events.length - 1].event)
                                        : 'N/A'}
                                    </span>
                                  </span>
                                </div>
                              </td>
                              <td className="py-4 px-4 align-top text-center whitespace-nowrap space-y-2">
                                <button
                                  onClick={() => setSelectedLog(log)}
                                  className="w-full inline-flex justify-center items-center gap-1.5 px-3 py-1.5 border border-blue-200 font-bold rounded-lg text-[10px] transition-colors shadow-xs bg-white hover:bg-blue-50 text-blue-700 cursor-pointer"
                                >
                                  <Eye size={12} className="text-blue-500" />
                                  Session Timeline
                                </button>
                              </td>
                            </tr>
                          );
                        }

                        return (
                        <tr key={log._id} className="hover:bg-zinc-50/40 transition-colors">
                          
                          {/* Timestamp */}
                          <td className="py-4 px-4 align-top whitespace-nowrap">
                            <span className="font-bold text-zinc-900 block">
                              {formatDateMMDDYYYY(log.agreedTimestamp, 'America/New_York')}
                            </span>
                            <span className="text-zinc-500 block text-[10px] mt-0.5">
                              {new Date(log.agreedTimestamp).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', second: '2-digit' })} EST
                            </span>
                          </td>
                          
                          {/* Client details */}
                          <td className="py-4 px-4 align-top">
                            <div className="font-semibold text-zinc-950 text-sm">{log.firstName} {log.lastName}</div>
                            <div className="text-zinc-500 font-medium mt-0.5">{log.email}</div>
                            {log.companyName && <div className="text-[10px] font-semibold text-purple-700 mt-1 bg-purple-50 px-2 py-0.5 rounded-md inline-block">{log.companyName}</div>}
                            {log.phone && <div className="text-[10px] text-zinc-400 mt-1 font-medium">📞 {log.phone}</div>}
                            
                            {log.address && (
                              <div className="text-[10px] text-zinc-500 mt-2 bg-zinc-50 p-2.5 rounded-lg border border-zinc-200/60 leading-relaxed max-w-xs">
                                <span className="font-semibold text-zinc-700 block text-[9px] uppercase tracking-wider mb-0.5">Billing Address:</span>
                                {log.address}, {log.city}, {log.state} {log.zipCode}, {log.country}
                              </div>
                            )}
                          </td>
                          
                          {/* Plan & Amount */}
                          <td className="py-4 px-4 align-top">
                            <div className="font-extrabold text-[#2ca01c] text-sm">${log.amountUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                            <div className="text-[10px] text-zinc-500 mt-1.5 leading-relaxed max-w-xs font-medium bg-zinc-50 p-1.5 rounded-lg border border-zinc-100">{log.planDetails}</div>
                            {log.paymentMethodLabel && (
                              <div className="text-[10px] font-semibold text-zinc-600 mt-1.5 inline-flex items-center gap-1">
                                💳 {log.paymentMethodLabel}
                              </div>
                            )}
                            {log.charges && log.charges.length > 1 && (
                              <div className="text-[10px] font-semibold text-emerald-700 mt-1.5 bg-emerald-50 px-2 py-1 rounded-lg border border-emerald-200 inline-block">
                                {log.charges.length} payments · ${log.totalCollectedUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} total collected
                              </div>
                            )}
                          </td>

                          {/* Compliance Status */}
                          <td className="py-4 px-4 align-top whitespace-nowrap">
                            {log.status === 'Completed' ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-green-50 text-green-700 border border-green-200">
                                <span className="w-1 h-1 rounded-full bg-green-600"></span>
                                Completed
                              </span>
                            ) : log.status === 'Failed' ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-red-50 text-red-700 border border-red-200">
                                <span className="w-1 h-1 rounded-full bg-red-600"></span>
                                Failed
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 animate-pulse">
                                <span className="w-1 h-1 rounded-full bg-amber-500"></span>
                                Pending
                              </span>
                            )}

                            {log.status === 'Failed' && log.failureReason && (
                              <div className="text-[9px] text-red-600 mt-1 max-w-[200px] whitespace-normal break-words" title={log.failureReason}>
                                {log.failureReason}
                              </div>
                            )}

                            {log.fsOrderReference && (
                              <div className="text-[9px] font-semibold text-zinc-500 mt-2 font-mono bg-zinc-50 p-1 border border-zinc-100 rounded inline-block">
                                Ref: {log.fsOrderReference}
                              </div>
                            )}
                            
                            {log.stripeSessionId && (
                              <div className="text-[9px] font-semibold text-zinc-500 mt-2 font-mono bg-zinc-50 p-1 border border-zinc-100 rounded inline-block">
                                Ref: {log.stripeSessionId.substring(0, 18)}...
                              </div>
                            )}
                            
                            {log.gateway === 'Authorize.net' && (
                              <div className="mt-1">
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                                  AUTH.NET
                                </span>
                              </div>
                            )}

                            {log.paymentGateway === 'Stripe' && (
                              <div className="mt-1">
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                  STRIPE
                                </span>
                              </div>
                            )}


                            {log.paymentGateway === 'Online Payment' && (
                              <div className="mt-1">
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-violet-50 text-violet-700 border border-violet-200">
                                  MANUAL
                                </span>
                              </div>
                            )}

                            {log.paymentGateway === 'Shopify Subscription' && (
                              <div className="mt-1">
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  SUBSCRIPTION
                                </span>
                              </div>
                            )}
                            {log.paymentGateway === 'Shopify' && (
                              <div className="mt-1">
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-green-50 text-green-700 border border-green-200">
                                  SHOPIFY
                                </span>
                              </div>
                            )}

                          </td>

                          {/* Action Button */}
                          <td className="py-4 px-4 align-top text-center whitespace-nowrap space-y-2">
                            <button
                              onClick={() => setSelectedLog(log)}
                              className="w-full inline-flex justify-center items-center gap-1.5 px-3 py-1.5 border border-zinc-200 font-bold rounded-lg text-[10px] transition-colors shadow-xs bg-white hover:bg-zinc-50 text-zinc-700 cursor-pointer"
                            >
                              <Eye size={12} className="text-zinc-500" />
                              View Details
                            </button>
                            <br />
                            <button
                              onClick={() => downloadPDF(log)}
                              disabled={log.status !== 'Completed'}
                              title={log.status !== 'Completed' ? "Payment pending. PDF unavailable." : ""}
                              className={`w-full inline-flex justify-center items-center gap-1.5 px-3 py-1.5 border border-zinc-200 font-bold rounded-lg text-[10px] transition-colors shadow-xs ${log.status === 'Completed' ? 'bg-white hover:bg-zinc-50 text-zinc-700 cursor-pointer' : 'bg-zinc-50 text-zinc-400 cursor-not-allowed opacity-60'}`}
                            >
                              <FileText size={12} className={log.status === 'Completed' ? 'text-zinc-500' : 'text-zinc-400'} />
                              PDF Consent
                            </button>
                            {log.status !== 'Completed' && (
                              <>
                                <br />
                                <button
                                  onClick={() => sendOrderEmail(log._id, 'failed')}
                                  disabled={sendingEmailId === log._id + 'failed'}
                                  className="w-full inline-flex justify-center items-center gap-1.5 px-3 py-1.5 border border-amber-200 font-bold rounded-lg text-[10px] transition-colors shadow-xs bg-white hover:bg-amber-50 text-amber-700 cursor-pointer disabled:opacity-50"
                                >
                                  <MailWarning size={12} className="text-amber-500" />
                                  {sendingEmailId === log._id + 'failed' ? 'Sending...' : 'Send Reminder'}
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile and Small Screen View (Sleek Minimalist Cards) */}
                <div className="block lg:hidden space-y-4">
                  {currentLogs.map((log) => (
                    <MobileLogCard key={log._id} log={log} downloadPDF={downloadPDF} />
                  ))}
                </div>
                {/* Pagination Controls */}
                {totalPages > 1 && (
                  <div className="flex items-center justify-between border-t border-zinc-200 pt-5 mt-6">
                    <button
                      onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                      disabled={currentPage === 1}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border border-zinc-200 rounded-lg bg-white hover:bg-zinc-50 disabled:opacity-50 text-zinc-700 shadow-xs transition-colors cursor-pointer"
                    >
                      <ChevronLeft size={14} /> Previous
                    </button>
                    <span className="text-xs text-zinc-500 font-semibold bg-zinc-50 px-3 py-1.5 rounded-md border border-zinc-200/50">
                      Page {currentPage} of {totalPages}
                    </span>
                    <button
                      onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                      disabled={currentPage === totalPages}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border border-zinc-200 rounded-lg bg-white hover:bg-zinc-50 disabled:opacity-50 text-zinc-700 shadow-xs transition-colors cursor-pointer"
                    >
                      Next <ChevronRight size={14} />
                    </button>
                  </div>
                )}
                
                {/* Modal for Details */}
                {selectedLog && (
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                    <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl relative flex flex-col" style={{ maxHeight: '90vh' }}>
                      {/* Sticky close button — always visible */}
                      <button
                        onClick={() => setSelectedLog(null)}
                        className="absolute top-4 right-4 z-10 text-zinc-400 hover:text-zinc-800 transition-colors p-1 bg-white/90 backdrop-blur-sm rounded-full shadow-sm border border-zinc-200"
                      >
                        <X size={20} />
                      </button>

                      {/* Scrollable content */}
                      <div className="overflow-y-auto flex-1 p-6 md:p-8">
                      
                      {selectedLog.logType === 'user_session' ? (
                        <>
                          <div className="flex items-center justify-between mb-6 border-b border-zinc-100 pb-4">
                            <div className="flex items-center gap-4">
                              <h2 className="text-xl font-bold text-zinc-900">Activity Session Timeline</h2>
                            </div>
                            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200">
                              Tracked Session
                            </span>
                          </div>

                          <div className="space-y-6 text-sm">
                            <div className="grid grid-cols-2 gap-4 bg-zinc-50 p-4 rounded-xl border border-zinc-100">
                              <div>
                                <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">User Identifier</p>
                                <p className="font-semibold text-zinc-900">{selectedLog.email || 'Unknown'}</p>
                                <p className="text-zinc-500 text-xs mt-0.5">IP: {selectedLog.ipAddress}</p>
                                {selectedLog.paymentId && <p className="text-zinc-500 text-xs mt-0.5 font-mono">ID: {selectedLog.paymentId}</p>}
                              </div>
                              <div>
                                <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">Targeted Product</p>
                                <p className="font-semibold text-zinc-900">{selectedLog.planDetails || 'N/A'}</p>
                                <p className="text-[#2ca01c] font-bold mt-0.5">${selectedLog.amount ? Number(selectedLog.amount).toLocaleString('en-US', { minimumFractionDigits: 2 }) : '0.00'}</p>
                              </div>
                            </div>

                            <div>
                              <h3 className="font-bold text-zinc-900 mb-4 border-b border-zinc-100 pb-2">Event Timeline</h3>
                              <div className="space-y-4 border-l-2 border-blue-200 ml-3 pb-2 overflow-y-auto" style={{ maxHeight: '380px' }}>
                                {selectedLog.events && selectedLog.events.map((evt: any, i: number) => (
                                  <div key={i} className="relative pl-6">
                                    <div className="absolute w-3 h-3 bg-blue-500 rounded-full -left-[7px] top-4 border-2 border-white shadow-sm"></div>
                                    <div className="bg-white border border-zinc-100 p-3 rounded-lg shadow-xs">
                                      <div className="flex justify-between items-start">
                                        <div>
                                          <span className="font-bold text-blue-800 text-xs uppercase tracking-wide bg-blue-50 px-2 py-0.5 rounded border border-blue-100">
                                            {formatEventLabel(evt.event)}
                                          </span>
                                          {evt.email && <p className="text-xs text-zinc-600 mt-2 font-medium">Entered Email: <span className="text-zinc-900">{evt.email}</span></p>}
                                          {evt.detail && typeof evt.detail === 'object' && (
                                            <p className="text-xs text-zinc-500 mt-1 font-mono">
                                              {Object.entries(evt.detail).map(([k, v]) => `${k}: ${v}`).join(' · ')}
                                            </p>
                                          )}
                                        </div>
                                        <div className="text-right">
                                          <span className="block text-xs font-semibold text-zinc-700">{new Date(evt.timestamp).toLocaleTimeString('en-US', { timeZone: 'America/New_York' })} EST</span>
                                          <span className="block text-[10px] text-zinc-400">{formatDateMMDDYYYY(evt.timestamp, 'America/New_York')}</span>
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="flex items-center justify-between mb-6 border-b border-zinc-100 pb-4">
                        <div className="flex items-center gap-4">
                          <h2 className="text-xl font-bold text-zinc-900">Transaction Record</h2>
                          {selectedLog.email && TEST_EMAILS.includes(selectedLog.email.toLowerCase()) && (
                            <span className="bg-rose-100 text-rose-700 border border-rose-200 font-black px-3 py-1 rounded-md text-[11px] uppercase tracking-[0.2em] shadow-sm">
                              TEST
                            </span>
                          )}
                        </div>
                        {selectedLog.status === 'Completed' ? (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-green-50 text-green-700 border border-green-200">
                            Completed
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200 animate-pulse">
                            Pending
                          </span>
                        )}
                      </div>
                      
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
                        <div className="space-y-4">
                          <div>
                            <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">Customer</p>
                            <p className="font-semibold text-zinc-900 text-base">{selectedLog.firstName} {selectedLog.lastName}</p>
                            <p className="text-zinc-500">{selectedLog.email}</p>
                            {selectedLog.phone && <p className="text-zinc-500 mt-1">📞 {selectedLog.phone}</p>}
                          </div>
                          
                          <div>
                            <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">Company</p>
                            {selectedLog.companyName ? (
                              <p className="font-semibold text-zinc-800">{selectedLog.companyName}</p>
                            ) : (
                              <p className="text-zinc-400 italic">Not provided</p>
                            )}
                          </div>
                          
                          <div>
                            <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">Billing Address</p>
                            {selectedLog.address ? (
                              <div className="text-zinc-700">
                                <p>{selectedLog.address}</p>
                                <p>{selectedLog.city}, {selectedLog.state} {selectedLog.zipCode}</p>
                                <p>{selectedLog.country || 'US'}</p>
                              </div>
                            ) : (
                              <p className="text-zinc-400 italic">Not provided</p>
                            )}
                          </div>
                        </div>
                        
                        <div className="space-y-4">
                          <div>
                            <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">Payment Amount</p>
                            <p className="font-extrabold text-[#2ca01c] text-xl">${selectedLog.amountUSD?.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD</p>
                          </div>
                          
                          <div>
                            <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">Product Details</p>
                            <p className="font-medium text-zinc-800">{selectedLog.planDetails}</p>
                          </div>

                          {selectedLog.paymentMethodLabel && (
                            <div>
                              <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">Payment Method</p>
                              <p className="font-medium text-zinc-800">{selectedLog.paymentMethodLabel}</p>
                            </div>
                          )}

                          <div>
                            <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">Transaction Data</p>
                            <div className="bg-zinc-50 rounded-lg p-3 border border-zinc-100 space-y-2 text-xs">
                              <div className="flex justify-between">
                                <span className="text-zinc-500">Date:</span>
                                <span className="font-semibold text-zinc-900">{selectedLog.agreedTimestamp ? formatDateMMDDYYYY(selectedLog.agreedTimestamp, 'America/New_York') : 'N/A'}</span>
                              </div>
                              <div className="flex justify-between items-center pb-2 border-b border-zinc-100">
                                <span className="text-zinc-500 text-sm">Time</span>
                                <span className="font-semibold text-zinc-900">{selectedLog.agreedTimestamp ? new Date(selectedLog.agreedTimestamp).toLocaleTimeString('en-US', { timeZone: 'America/New_York' }) + ' EST' : 'N/A'}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-zinc-500">Gateway:</span>
                                <span className="font-semibold text-zinc-900">{selectedLog.paymentGateway || selectedLog.gateway || 'Whop'}</span>
                              </div>
                              <div className="flex justify-between border-t border-zinc-200/60 pt-2 mt-2">
                                <span className="text-zinc-500">Reference:</span>
                                <span className="font-mono font-semibold text-zinc-900">{selectedLog.whopSessionId || selectedLog.fsOrderReference || selectedLog.stripeSessionId || selectedLog._id}</span>
                              </div>
                              <div className="flex justify-between border-t border-zinc-200/60 pt-2 mt-2">
                                <span className="text-zinc-500">IP Address:</span>
                                <span className="font-mono font-semibold text-zinc-900">{selectedLog.ipAddress || 'Unknown'}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-zinc-500">Device/Browser:</span>
                                <span className="font-semibold text-zinc-900">{selectedLog.deviceType || 'Unknown'} / {selectedLog.browser || 'Unknown'}</span>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Online Payment: Proof of Payment section */}
                      {selectedLog.paymentGateway === 'Online Payment' && (
                        <div className="mt-6 p-4 bg-violet-50 border border-violet-200 rounded-xl">
                          <p className="text-[10px] font-bold text-violet-500 uppercase tracking-wider mb-3">Payment Proof</p>
                          {selectedLog.paymentProofUrl ? (
                            selectedLog.paymentProofType === 'image' ? (
                              <div className="space-y-2">
                                <img
                                  src={selectedLog.paymentProofUrl}
                                  alt="Payment Proof"
                                  className="max-h-64 rounded-lg border border-violet-200 object-contain w-full bg-white"
                                />
                                <a
                                  href={selectedLog.paymentProofUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-700 hover:underline"
                                >
                                  <FileText size={12} /> Open full image
                                </a>
                              </div>
                            ) : (
                              <a
                                href={`/api/proxy-fetch?url=${encodeURIComponent(selectedLog.paymentProofUrl)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-2 px-4 py-2 bg-violet-700 text-white text-xs font-semibold rounded-lg hover:bg-violet-800 transition-colors"
                              >
                                <FileText size={14} /> Open Payment Proof PDF
                              </a>
                            )
                          ) : (
                            <p className="text-xs text-violet-400 italic">Proof file not yet uploaded.</p>
                          )}
                        </div>
                      )}

                      {selectedLog.charges && selectedLog.charges.length > 1 && (
                        <div className="mt-6">
                          <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-3">
                            Billing History — {selectedLog.charges.length} payments · ${selectedLog.totalCollectedUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} total
                          </p>
                          <div className="space-y-2 max-h-64 overflow-y-auto">
                            {selectedLog.charges.map((charge: any, i: number) => (
                              <div key={charge._id || i} className="flex justify-between items-center bg-zinc-50 border border-zinc-100 p-3 rounded-lg">
                                <div>
                                  <div className="text-xs font-semibold text-zinc-900">
                                    {formatDateMMDDYYYY(charge.paidAt || charge.createdAt, 'America/New_York')}
                                  </div>
                                  {charge.fsOrderReference && (
                                    <div className="text-[9px] font-mono text-zinc-400 mt-0.5">Ref: {charge.fsOrderReference}</div>
                                  )}
                                </div>
                                <div className="flex items-center gap-3">
                                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-bold ${charge.status === 'Completed' ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>
                                    {charge.status}
                                  </span>
                                  <span className="text-sm font-extrabold text-[#2ca01c]">
                                    ${Number(charge.amountUSD).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                  </span>
                                  <button
                                    onClick={() => downloadPDF(charge)}
                                    disabled={charge.status !== 'Completed'}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-zinc-200 font-bold rounded-lg text-[9px] bg-white hover:bg-zinc-50 text-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                                  >
                                    <FileText size={10} /> PDF
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="mt-8 pt-4 border-t border-zinc-100 flex flex-wrap justify-between items-center gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {process.env.NODE_ENV === 'development' && selectedLog.status !== 'Completed' && (
                            <button
                              onClick={() => {
                                if (window.confirm('Mark this transaction as paid manually? This will unlock the PDF consent log.')) {
                                  markLogAsPaid(selectedLog._id);
                                }
                              }}
                              className="px-4 py-2 bg-green-600 text-white font-semibold rounded-lg hover:bg-green-700 transition-colors shadow-sm text-sm cursor-pointer"
                            >
                              Mark as Paid
                            </button>
                          )}
                          {selectedLog.status !== 'Completed' && (
                            <button
                              onClick={() => sendOrderEmail(selectedLog._id, 'failed')}
                              disabled={sendingEmailId === selectedLog._id + 'failed'}
                              className="inline-flex items-center gap-1.5 px-4 py-2 border border-amber-200 bg-white hover:bg-amber-50 text-amber-700 font-semibold rounded-lg text-sm transition-colors shadow-sm cursor-pointer disabled:opacity-50"
                            >
                              <MailWarning size={14} />
                              {sendingEmailId === selectedLog._id + 'failed' ? 'Sending...' : 'Send Payment Reminder'}
                            </button>
                          )}
                        </div>
                        <button
                          onClick={() => setSelectedLog(null)}
                          className="px-6 py-2 bg-zinc-900 text-white font-semibold rounded-lg hover:bg-zinc-800 transition-colors shadow-sm text-sm cursor-pointer"
                        >
                          Close Details
                        </button>
                      </div>
                      </>
                      )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Tab 3: Send a standalone email (not tied to an existing order) */}
        {activeTab === 'email' && (
          <div className="space-y-8">
          <div className="max-w-2xl">
            <form onSubmit={sendCustomEmail} className="bg-white border border-zinc-200 rounded-xl shadow-xs p-6 md:p-8 space-y-6">
              <div>
                <h2 className="text-base font-semibold text-zinc-900 flex items-center gap-2">
                  <Mail size={16} className="text-zinc-400" />
                  Send Transactional Email
                </h2>
                <p className="text-xs text-zinc-500 mt-0.5">Fill in the fields and send a receipt, payment reminder, or refund confirmation directly — no existing order required.</p>
              </div>

              {/* Email type toggle */}
              <div className="bg-zinc-50 rounded-lg p-4 border border-zinc-200">
                <label className="block mb-2 font-medium text-xs text-zinc-500 uppercase tracking-wider">Email Type</label>
                <div className="flex bg-white rounded-md border border-zinc-200 p-1">
                  <button
                    type="button"
                    onClick={() => setEmailType('success')}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors cursor-pointer ${emailType === 'success' ? 'bg-[#2ca01c] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Payment Receipt
                  </button>
                  <button
                    type="button"
                    onClick={() => setEmailType('failed')}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors cursor-pointer ${emailType === 'failed' ? 'bg-amber-500 text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Payment Reminder
                  </button>
                  <button
                    type="button"
                    onClick={() => setEmailType('refund')}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors cursor-pointer ${emailType === 'refund' ? 'bg-sky-600 text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Refund
                  </button>
                  <button
                    type="button"
                    onClick={() => setEmailType('survey')}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors cursor-pointer ${emailType === 'survey' ? 'bg-indigo-600 text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Survey
                  </button>
                  <button
                    type="button"
                    onClick={() => setEmailType('query')}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors cursor-pointer ${emailType === 'query' ? 'bg-purple-600 text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Query
                  </button>
                </div>
              </div>

              {/* Common fields */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 border-t pt-5 border-zinc-100">
                <div>
                  <label className="block mb-1.5 font-semibold text-xs text-zinc-900">
                    Recipient Email *
                    {isCheckingSingleHistory && <span className="ml-2 text-[10px] font-normal text-zinc-400">checking prior sends…</span>}
                  </label>
                  <input
                    type="email"
                    required
                    value={emailForm.toEmail}
                    onChange={(e) => updateEmailForm('toEmail', e.target.value)}
                    placeholder="customer@example.com"
                    className={`flex h-10 w-full rounded-md border bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 ${singleEmailDomainInvalid ? 'border-red-400 focus:ring-red-300/30' : 'border-[#2ca01c] focus:ring-[#2ca01c]/30'}`}
                  />
                  {singleEmailDomainInvalid && (
                    <p className="mt-1.5 text-[11px] font-semibold text-red-700 flex items-center gap-1.5">
                      <AlertCircle size={13} className="shrink-0" />
                      {singleEmailDomainInvalid} — this address will bounce.
                    </p>
                  )}
                </div>
                <div>
                  <label className="block mb-1.5 font-medium text-xs text-zinc-500">Customer Name</label>
                  <input
                    type="text"
                    value={emailForm.customerName}
                    onChange={(e) => updateEmailForm('customerName', e.target.value)}
                    placeholder="Jane Doe"
                    className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c]"
                  />
                </div>
                <div>
                  <label className="block mb-1.5 font-medium text-xs text-zinc-500">
                    Company Name
                    {emailType === 'survey' && <span className="text-[10px] text-zinc-400 italic font-normal"> (included in the survey link and shown in the email)</span>}
                  </label>
                  <input
                    type="text"
                    value={emailForm.companyName}
                    onChange={(e) => updateEmailForm('companyName', e.target.value)}
                    placeholder="Acme Corp"
                    className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c]"
                  />
                </div>
                {emailType !== 'survey' && emailType !== 'query' && (
                  <>
                <div>
                  <label className="block mb-1.5 font-medium text-xs text-zinc-500">Order ID <span className="text-[10px] text-zinc-400 italic font-normal">(optional, auto-generated if blank)</span></label>
                  <input
                    type="text"
                    value={emailForm.orderId}
                    onChange={(e) => updateEmailForm('orderId', e.target.value)}
                    placeholder="e.g. Mongo _id or invoice #"
                    className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c]"
                  />
                </div>
                <div>
                  <label className="block mb-1.5 font-medium text-xs text-zinc-500">
                    Product
                    {reminderGateway === 'shopifySubscription' && (
                      <span className="text-[10px] text-zinc-400 italic font-normal"> (fixed to Payroll for Shopify Subscription)</span>
                    )}
                  </label>
                  <select
                    value={emailProductCode}
                    onChange={(e) => setEmailProductCode(e.target.value)}
                    disabled={reminderGateway === 'shopifySubscription'}
                    className={`flex h-10 w-full rounded-md border border-zinc-200 px-3 py-2 text-sm shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c] ${reminderGateway === 'shopifySubscription' ? 'bg-zinc-50 text-zinc-500 cursor-not-allowed' : 'bg-white text-zinc-800 cursor-pointer'}`}
                  >
                    <optgroup label="QuickBooks Enterprise">
                      {editions.map((e) => (
                        <option key={e.value} value={e.value}>{`QuickBooks Enterprise ${e.name} Edition`}</option>
                      ))}
                    </optgroup>
                    <optgroup label="Custom Products">
                      {customProducts.map((p) => (
                        <option key={p.value} value={p.value}>{p.name}</option>
                      ))}
                    </optgroup>
                  </select>
                </div>

                {isEmailProductQbEdition && (
                  <>
                    <div>
                      <label className="block mb-1.5 font-medium text-xs text-zinc-500">Number of Users</label>
                      <input
                        type="number"
                        min="1"
                        value={emailUsers}
                        onChange={(e) => setEmailUsers(Math.max(1, parseInt(e.target.value) || 1))}
                        className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c]"
                      />
                    </div>
                    <div>
                      <label className="block mb-1.5 font-medium text-xs text-zinc-500">Contract Period</label>
                      <select
                        value={emailYears}
                        onChange={(e) => setEmailYears(parseInt(e.target.value))}
                        className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c] cursor-pointer"
                      >
                        <option value={1}>1 Year</option>
                        <option value={2}>2 Years</option>
                        <option value={3}>3 Years</option>
                      </select>
                    </div>
                  </>
                )}

                <div className="md:col-span-2">
                  <label className="block mb-1.5 font-medium text-xs text-zinc-500">Plan / Product Details <span className="text-[10px] text-zinc-400 italic font-normal">(shown in the email — auto-filled from Product above)</span></label>
                  {!planDetailsIsCustom ? (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        readOnly
                        value={emailForm.planDetails}
                        className="flex h-10 w-full rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-600 shadow-xs cursor-not-allowed"
                      />
                      <button
                        type="button"
                        onClick={() => setPlanDetailsIsCustom(true)}
                        className="shrink-0 px-3 rounded-md border border-zinc-200 text-xs font-semibold text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                      >
                        Edit text
                      </button>
                    </div>
                  ) : (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        autoFocus
                        value={emailForm.planDetails}
                        onChange={(e) => updateEmailForm('planDetails', e.target.value)}
                        placeholder="Type a custom plan/product name"
                        className="flex h-10 w-full rounded-md border border-[#2ca01c] bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30"
                      />
                      <button
                        type="button"
                        onClick={() => setPlanDetailsIsCustom(false)}
                        className="shrink-0 px-3 rounded-md border border-zinc-200 text-xs font-semibold text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                      >
                        Back to auto
                      </button>
                    </div>
                  )}
                </div>
                <div className="md:col-span-2">
                  <label className="block mb-1.5 font-medium text-xs text-zinc-500">{emailType === 'refund' ? 'Refund Method Label' : 'Payment Method Label'}</label>
                  <input
                    type="text"
                    value={emailForm.paymentMethodLabel}
                    onChange={(e) => updateEmailForm('paymentMethodLabel', e.target.value)}
                    placeholder={emailType === 'success' ? 'e.g. VISA ending in 1234' : emailType === 'refund' ? 'e.g. VISA ending in 1234' : 'e.g. AMEX ending in 6043'}
                    className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c]"
                  />
                </div>
                  </>
                )}
                {emailType === 'query' && (
                  <>
                    <div className="md:col-span-2">
                      <label className="block mb-1.5 font-semibold text-xs text-zinc-900">Title / Subject *</label>
                      <input
                        type="text"
                        required
                        value={emailForm.queryTitle}
                        onChange={(e) => updateEmailForm('queryTitle', e.target.value)}
                        placeholder="e.g. Following up on your recent order"
                        className="flex h-10 w-full rounded-md border border-purple-300 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-purple-300/30 focus:border-purple-400"
                      />
                      <p className="mt-1 text-[10px] text-zinc-400">Used as both the email subject line and the heading shown in the message.</p>
                    </div>
                    <div className="md:col-span-2">
                      <label className="block mb-1.5 font-semibold text-xs text-zinc-900">Message *</label>
                      <textarea
                        required
                        rows={8}
                        value={emailForm.queryBody}
                        onChange={(e) => updateEmailForm('queryBody', e.target.value)}
                        placeholder={"Write the message body here. This appears after the greeting exactly as typed.\n\nLeave a blank line between paragraphs."}
                        className="flex w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-purple-300/30 focus:border-purple-400 resize-y"
                      />
                    </div>
                  </>
                )}
                {emailType === 'success' && (
                  <>
                    <div>
                      <label className="block mb-1.5 font-medium text-xs text-zinc-500">License Number <span className="text-[10px] text-zinc-400 italic font-normal">(optional)</span></label>
                      <input
                        type="text"
                        value={emailForm.licenseNumber}
                        onChange={(e) => updateEmailForm('licenseNumber', e.target.value)}
                        placeholder="e.g. 1234-5678-9012-345"
                        className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c]"
                      />
                    </div>
                    <div>
                      <label className="block mb-1.5 font-medium text-xs text-zinc-500">Product Number <span className="text-[10px] text-zinc-400 italic font-normal">(optional)</span></label>
                      <input
                        type="text"
                        value={emailForm.productNumber}
                        onChange={(e) => updateEmailForm('productNumber', e.target.value)}
                        placeholder="e.g. 962-891"
                        className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c]"
                      />
                    </div>
                    <div>
                      <label className="block mb-1.5 font-semibold text-xs text-zinc-900">Security Pin *</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        required
                        maxLength={SECURITY_PIN_MAX_DIGITS}
                        value={emailForm.securityPin}
                        onChange={(e) => updateEmailForm('securityPin', e.target.value.replace(/\D/g, '').slice(0, SECURITY_PIN_MAX_DIGITS))}
                        placeholder="e.g. 4821"
                        className="flex h-10 w-full rounded-md border border-[#2ca01c] bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 font-semibold"
                      />
                    </div>
                  </>
                )}
              </div>

              {/* Type-specific fields */}
              {emailType === 'success' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5 border-t pt-5 border-zinc-100">
                  <div>
                    <label className="block mb-1.5 font-semibold text-xs text-zinc-900">Amount Paid ($) *</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={emailForm.amountUSD}
                      onChange={(e) => updateEmailForm('amountUSD', e.target.value)}
                      placeholder="22.05"
                      className="flex h-10 w-full rounded-md border border-[#2ca01c] bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block mb-1.5 font-medium text-xs text-zinc-500">Payment Date</label>
                    <DateFilterInput
                      value={emailForm.paidAt}
                      onChange={(iso) => updateEmailForm('paidAt', iso)}
                      className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c]"
                    />
                  </div>
                  <div>
                    <label className="block mb-1.5 font-medium text-xs text-zinc-500">Due Date <span className="text-zinc-300">(optional)</span></label>
                    <DateFilterInput
                      value={emailForm.receiptDueDate}
                      onChange={(iso) => updateEmailForm('receiptDueDate', iso)}
                      className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2ca01c]/30 focus:border-[#2ca01c]"
                    />
                  </div>
                </div>
              ) : emailType === 'refund' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5 border-t pt-5 border-zinc-100">
                  <div>
                    <label className="block mb-1.5 font-semibold text-xs text-zinc-900">Refund Amount ($) *</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={emailForm.refundAmountUSD}
                      onChange={(e) => updateEmailForm('refundAmountUSD', e.target.value)}
                      placeholder="22.05"
                      className="flex h-10 w-full rounded-md border border-sky-600 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-sky-600/30 font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block mb-1.5 font-medium text-xs text-zinc-500">Refund Date</label>
                    <DateFilterInput
                      value={emailForm.refundedAt}
                      onChange={(iso) => updateEmailForm('refundedAt', iso)}
                      className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block mb-1.5 font-medium text-xs text-zinc-500">Reason <span className="text-[10px] text-zinc-400 italic font-normal">(optional)</span></label>
                    <input
                      type="text"
                      value={emailForm.refundReason}
                      onChange={(e) => updateEmailForm('refundReason', e.target.value)}
                      placeholder="e.g. Duplicate charge"
                      className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
                    />
                  </div>
                </div>
              ) : emailType === 'failed' ? (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-5 border-t pt-5 border-zinc-100">
                  <div>
                    <label className="block mb-1.5 font-semibold text-xs text-zinc-900">
                      {reminderGateway === 'shopifySubscription' ? 'Subscription Tier *' : 'Amount Due ($) *'}
                    </label>
                    {reminderGateway === 'shopifySubscription' ? (
                      <select
                        required
                        value={emailSubscriptionTier}
                        onChange={(e) => setEmailSubscriptionTier(e.target.value)}
                        className="flex h-10 w-full rounded-md border border-amber-500 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-amber-500/30 font-semibold cursor-pointer"
                      >
                        {EMAIL_SUBSCRIPTION_TIERS.map((tier) => (
                          <option key={tier} value={tier}>${tier} / month</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        value={emailForm.amountDueUSD}
                        onChange={(e) => updateEmailForm('amountDueUSD', e.target.value)}
                        placeholder="22.05"
                        className="flex h-10 w-full rounded-md border border-amber-500 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-amber-500/30 font-semibold"
                      />
                    )}
                  </div>
                  <div>
                    <label className="block mb-1.5 font-medium text-xs text-zinc-500">Due Date *</label>
                    <DateFilterInput
                      value={emailForm.dueDate}
                      onChange={(iso) => updateEmailForm('dueDate', iso)}
                      required
                      className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
                    />
                  </div>
                  <div>
                    <label className="block mb-1.5 font-medium text-xs text-zinc-500">Cancellation Date *</label>
                    <DateFilterInput
                      value={emailForm.cancellationDate}
                      onChange={(iso) => updateEmailForm('cancellationDate', iso)}
                      required
                      className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-xs focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
                    />
                  </div>

                  <div className="md:col-span-3 bg-amber-50/60 rounded-lg p-4 border border-amber-200">
                    <label className="block mb-2 font-medium text-xs text-amber-700 uppercase tracking-wider">"Update now" button link</label>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 bg-white rounded-md border border-zinc-200 p-1">
                      <button
                        type="button"
                        onClick={() => setReminderGateway('')}
                        className={`text-xs font-semibold py-2 px-1.5 rounded transition-colors cursor-pointer ${reminderGateway === '' ? 'bg-zinc-700 text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                      >
                        Contact support
                      </button>
                      <button
                        type="button"
                        onClick={() => setReminderGateway('authorize')}
                        className={`text-xs font-semibold py-2 px-1.5 rounded transition-colors cursor-pointer ${reminderGateway === 'authorize' ? 'bg-[#0075ff] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                      >
                        Authorize.net
                      </button>
                      {/* STRIPE CURRENTLY DISABLED
                      <button
                        type="button"
                        onClick={() => setReminderGateway('stripe')}
                        className={`text-xs font-semibold py-2 px-1.5 rounded transition-colors cursor-pointer ${reminderGateway === 'stripe' ? 'bg-[#635bff] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                      >
                        Stripe
                      </button>
                      */}
                      {/* SHOPIFY CURRENTLY DISABLED — temporarily off as a payment gateway for
                          new "Update now" links (2026-10-16). Shopify Subscription is unaffected.
                      <button
                        type="button"
                        onClick={() => setReminderGateway('shopify')}
                        className={`text-xs font-semibold py-2 px-1.5 rounded transition-colors cursor-pointer ${reminderGateway === 'shopify' ? 'bg-[#95BF47] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                      >
                        Shopify
                      </button>
                      */}
                      {/* SHOPIFY SUBSCRIPTION CURRENTLY DISABLED — temporarily off alongside
                          plain Shopify above (2026-10-16).
                      <button
                        type="button"
                        onClick={() => setReminderGateway('shopifySubscription')}
                        className={`text-xs font-semibold py-2 px-1.5 rounded transition-colors cursor-pointer ${reminderGateway === 'shopifySubscription' ? 'bg-emerald-600 text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                      >
                        Shopify Subscription
                      </button>
                      */}
                      <button
                        type="button"
                        onClick={() => setReminderGateway('paydollar')}
                        className={`text-xs font-semibold py-2 px-1.5 rounded transition-colors cursor-pointer ${reminderGateway === 'paydollar' ? 'bg-[#e4002b] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                      >
                        PayDollar
                      </button>
                    </div>

                    <p className="text-[10px] text-amber-700/80 mt-2 leading-relaxed">
                      {reminderGateway === 'shopifySubscription'
                        ? `"Update now" will open a real Shopify recurring checkout for $${emailSubscriptionTier}/month — "QuickBooks Payroll (Monthly Subscription)" — the customer logs in and subscribes like any other invoice link.`
                        : reminderGateway
                        ? `"Update now" will open a real ${reminderGateway === 'authorize' ? 'Authorize.net' : reminderGateway === 'paydollar' ? 'PayDollar' : 'Shopify'} checkout for $${emailForm.amountDueUSD || '0.00'} — labeled "${emailProductDisplayName}"${isEmailProductQbEdition ? ` (${emailUsers} user${emailUsers === 1 ? '' : 's'}, ${emailYears} year${emailYears === 1 ? '' : 's'})` : ''} — the customer logs in and pays like any other invoice link.`
                        : 'No gateway selected — "Update now" will just open a support email instead of a live checkout.'}
                    </p>
                  </div>
                </div>
              ) : null}

              {singleSendPrior && (
                <div className={`rounded-lg p-3 border ${singleSendPrior.isRecent ? 'bg-red-50 border-red-200' : 'bg-zinc-50 border-zinc-200'}`}>
                  <p className={`text-[11px] font-semibold flex items-center gap-1.5 ${singleSendPrior.isRecent ? 'text-red-700' : 'text-zinc-600'}`}>
                    {singleSendPrior.isRecent && <AlertCircle size={13} className="shrink-0" />}
                    {emailType === 'success' ? 'A receipt' : emailType === 'refund' ? 'A refund email' : emailType === 'survey' ? 'A survey email' : emailType === 'query' ? 'A message' : 'A reminder'} was already sent to this address on {singleSendPrior.label}
                    {singleSendPrior.isRecent ? ' — less than a week ago.' : '.'}
                  </p>
                </div>
              )}

              {singleDuplicateConfirming && (
                <div className="border border-red-300 bg-red-50 rounded-lg p-4">
                  <p className="text-xs font-bold text-red-900">Send it again anyway?</p>
                  <p className="text-[11px] text-red-800 mt-1">
                    This recipient already got {emailType === 'success' ? 'a receipt' : emailType === 'refund' ? 'a refund email' : emailType === 'survey' ? 'a survey email' : emailType === 'query' ? 'a message' : 'a reminder'} on {singleSendPrior?.label}. This cannot be undone.
                  </p>
                  <div className="flex gap-2 mt-3">
                    <button
                      type="submit"
                      disabled={isSendingCustomEmail}
                      className="inline-flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-lg text-xs cursor-pointer disabled:opacity-50"
                    >
                      {isSendingCustomEmail ? 'Sending…' : 'Yes, send it again'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSingleDuplicateConfirming(false)}
                      className="inline-flex items-center gap-2 px-4 py-2 border border-zinc-200 text-zinc-700 font-bold rounded-lg text-xs cursor-pointer hover:bg-zinc-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {!singleDuplicateConfirming && (
                <button
                  type="submit"
                  disabled={isSendingCustomEmail}
                  className={`w-full py-2.5 disabled:bg-zinc-100 text-white disabled:text-zinc-400 font-semibold rounded-lg text-xs transition-all cursor-pointer shadow-sm disabled:cursor-not-allowed border border-zinc-950/10 ${emailType === 'success' ? 'bg-[#2ca01c] hover:bg-[#248a18]' : emailType === 'refund' ? 'bg-sky-600 hover:bg-sky-700' : emailType === 'survey' ? 'bg-indigo-600 hover:bg-indigo-700' : emailType === 'query' ? 'bg-purple-600 hover:bg-purple-700' : 'bg-amber-500 hover:bg-amber-600'}`}
                >
                  {isSendingCustomEmail ? 'Sending...' : emailType === 'success' ? 'Send Payment Receipt' : emailType === 'refund' ? 'Send Refund Email' : emailType === 'survey' ? 'Send Survey Email' : emailType === 'query' ? 'Send Message' : 'Send Payment Reminder'}
                </button>
              )}
            </form>
          </div>
          </div>
        )}

        {/* Tab: Email Logs — every receipt/reminder ever sent, with delivery + engagement status */}
        {activeTab === 'sentEmails' && (
          <div className="space-y-8">
          {/* Sent Emails history */}
          <div className="bg-white border border-zinc-200 rounded-xl shadow-xs">
            <div className="p-6 md:p-8 pb-4 flex items-center justify-between gap-4 flex-wrap">
              <div>
                <h2 className="text-base font-semibold text-zinc-900 flex items-center gap-2">
                  <Mail size={16} className="text-zinc-400" />
                  Sent Emails
                </h2>
                <p className="text-xs text-zinc-500 mt-0.5">Every receipt and reminder ever sent, automatic or manual, with the data used to build it.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
                <div className="relative flex-1 min-w-[160px] md:flex-none">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="text"
                    value={emailLogsSearch}
                    onChange={(e) => setEmailLogsSearch(e.target.value)}
                    placeholder="Search by email or name…"
                    className="pl-7 pr-3 py-1.5 border border-zinc-200 rounded-lg text-[11px] w-full md:w-48 focus:outline-none focus:ring-1 focus:ring-blue-300"
                  />
                </div>
                <select
                  value={emailLogsType}
                  onChange={(e) => setEmailLogsType(e.target.value)}
                  className="border border-zinc-200 rounded-lg text-[11px] px-2 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-blue-300 cursor-pointer"
                >
                  <option value="">All types</option>
                  <option value="receipt">Receipt</option>
                  <option value="reminder">Reminder</option>
                  <option value="refund">Refund</option>
                  <option value="survey">Survey</option>
                  <option value="query">Query</option>
                </select>
                <select
                  value={emailLogsTrigger}
                  onChange={(e) => setEmailLogsTrigger(e.target.value)}
                  className="border border-zinc-200 rounded-lg text-[11px] px-2 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-blue-300 cursor-pointer"
                >
                  <option value="">All sources</option>
                  <option value="admin-bulk">Bulk email</option>
                  <option value="admin-manual">Manual (Send Email tab)</option>
                  <option value="admin-order">Payment link order</option>
                  <option value="authorize-webhook">Authorize webhook</option>
                  <option value="authorize-sync">Authorize sync</option>
                  <option value="authorize-complete">Authorize complete</option>
                </select>
                <div className="flex items-center gap-1">
                  <DateFilterInput
                    value={emailLogsDateFrom}
                    onChange={setEmailLogsDateFrom}
                    maxIso={emailLogsDateTo || getTodayDateString('America/New_York')}
                    className="border border-zinc-200 rounded-lg text-[11px] px-2 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-blue-300 w-[90px]"
                  />
                  <span className="text-zinc-400 text-[10px]">to</span>
                  <DateFilterInput
                    value={emailLogsDateTo}
                    onChange={setEmailLogsDateTo}
                    maxIso={getTodayDateString('America/New_York')}
                    className="border border-zinc-200 rounded-lg text-[11px] px-2 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-blue-300 w-[90px]"
                  />
                </div>
                <select
                  value={emailLogsPerPage}
                  onChange={(e) => setEmailLogsPerPage(Number(e.target.value))}
                  className="border border-zinc-200 rounded-lg text-[11px] px-2 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-blue-300 cursor-pointer"
                >
                  <option value={10}>10 / page</option>
                  <option value={20}>20 / page</option>
                  <option value={50}>50 / page</option>
                  <option value={100}>100 / page</option>
                </select>
                <button
                  type="button"
                  onClick={reconcileDelivery}
                  disabled={isReconciling}
                  title="Resend only — MailPace and MailerSend rows update automatically via webhook once one is configured, not through this button."
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-blue-200 font-semibold rounded-lg text-[11px] whitespace-nowrap transition-colors shadow-xs bg-white hover:bg-blue-50 text-blue-700 cursor-pointer disabled:opacity-50"
                >
                  <MailWarning size={12} className={isReconciling ? 'animate-pulse' : ''} />
                  {isReconciling ? 'Checking…' : 'Check delivery (Resend)'}
                </button>
                <button
                  type="button"
                  onClick={() => fetchEmailLogs(emailLogsPage)}
                  disabled={isLoadingEmailLogs}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-zinc-200 font-semibold rounded-lg text-[11px] whitespace-nowrap transition-colors shadow-xs bg-white hover:bg-zinc-50 text-zinc-700 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={12} className={isLoadingEmailLogs ? 'animate-spin' : ''} />
                  Refresh
                </button>
              </div>
            </div>
            <p className="px-6 md:px-8 -mt-2 pb-2 text-[10px] text-zinc-400">
              MailPace and MailerSend rows update automatically once their webhook is configured — "Check delivery" only re-checks Resend-tracked rows.
            </p>

            {isLoadingEmailLogs ? (
              <p className="text-xs text-zinc-400 px-6 md:px-8 pb-8">Loading sent emails...</p>
            ) : emailLogsList.length === 0 ? (
              <p className="text-xs text-zinc-400 px-6 md:px-8 pb-8">
                {(emailLogsSearch.trim() || emailLogsTrigger || emailLogsType || emailLogsDateFrom || emailLogsDateTo)
                  ? 'No emails match these filters.'
                  : 'No emails have been sent yet.'}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-t border-zinc-100 bg-zinc-50/60 text-left text-[10px] uppercase tracking-wider text-zinc-500">
                      <th className="py-2.5 px-4 font-semibold">Sent</th>
                      <th className="py-2.5 px-4 font-semibold">Type</th>
                      <th className="py-2.5 px-4 font-semibold">Recipient</th>
                      <th className="py-2.5 px-4 font-semibold">Plan</th>
                      <th className="py-2.5 px-4 font-semibold">Amount</th>
                      <th className="py-2.5 px-4 font-semibold">Trigger</th>
                      <th className="py-2.5 px-4 font-semibold">Provider</th>
                      <th className="py-2.5 px-4 font-semibold">Delivery</th>
                      <th className="py-2.5 px-4 font-semibold">Engagement</th>
                      <th className="py-2.5 px-4 font-semibold text-right">Data</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {emailLogsList.map((entry) => (
                      <tr key={entry._id} className="hover:bg-zinc-50/40 transition-colors">
                        <td className="py-3 px-4 align-top whitespace-nowrap text-zinc-500">
                          {entry.sentAt ? formatDateMMDDYYYY(entry.sentAt, 'America/New_York') : 'N/A'}
                          <div className="text-[10px] text-zinc-400">{entry.sentAt ? new Date(entry.sentAt).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' }) + ' EST' : ''}</div>
                        </td>
                        <td className="py-3 px-4 align-top">
                          <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold border ${entry.type === 'reminder' ? 'bg-amber-50 text-amber-700 border-amber-200' : entry.type === 'refund' ? 'bg-sky-50 text-sky-700 border-sky-200' : entry.type === 'query' ? 'bg-purple-50 text-purple-700 border-purple-200' : entry.type === 'survey' ? 'bg-indigo-50 text-indigo-700 border-indigo-200' : 'bg-green-50 text-green-700 border-green-200'}`}>
                            {entry.type === 'reminder' ? 'REMINDER' : entry.type === 'refund' ? 'REFUND' : entry.type === 'query' ? 'QUERY' : entry.type === 'survey' ? 'SURVEY' : 'RECEIPT'}
                          </span>
                        </td>
                        <td className="py-3 px-4 align-top">
                          <div className="font-semibold text-zinc-900">{entry.customerName || '—'}</div>
                          <div className="text-zinc-500">{entry.toEmail}</div>
                        </td>
                        <td className="py-3 px-4 align-top text-zinc-600 max-w-[220px] truncate" title={entry.planDetails}>{entry.planDetails || '—'}</td>
                        <td className="py-3 px-4 align-top font-semibold text-zinc-800">{entry.type !== 'query' && entry.type !== 'survey' && entry.amountUSD !== undefined && entry.amountUSD !== null ? `$${Number(entry.amountUSD).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}</td>
                        <td className="py-3 px-4 align-top">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold bg-zinc-100 text-zinc-600 border border-zinc-200">
                            {entry.trigger || 'unknown'}
                          </span>
                        </td>
                        <td className="py-3 px-4 align-top">
                          <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold border ${PROVIDER_STYLE[entry.provider] || 'bg-zinc-100 text-zinc-500 border-zinc-200'}`}>
                            {(entry.provider || 'unknown').toUpperCase()}
                          </span>
                        </td>
                        <td className="py-3 px-4 align-top">
                          <button
                            type="button"
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect()
                              setStatusPopover({
                                entry,
                                top: rect.bottom + 6,
                                left: Math.max(8, Math.min(rect.left, window.innerWidth - 348)),
                              })
                            }}
                            title="Click for details"
                            className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold border cursor-pointer hover:brightness-95 ${DELIVERY_STATUS_STYLE[entry.deliveryStatus] || 'bg-zinc-100 text-zinc-500 border-zinc-200'}`}
                          >
                            {(entry.deliveryStatus || 'unknown').toUpperCase()}
                          </button>
                        </td>
                        <td className="py-3 px-4 align-top">
                          {entry.clickedAt ? (
                            <span title={`Clicked ${entry.clickCount || 1}×${entry.lastClickedUrl ? ' — ' + entry.lastClickedUrl : ''}`}
                              className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold border bg-blue-50 text-blue-700 border-blue-200">
                              CLICKED
                            </span>
                          ) : entry.openedAt ? (
                            <span title={`Opened ${entry.openCount || 1}×`}
                              className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold border bg-indigo-50 text-indigo-700 border-indigo-200">
                              OPENED
                            </span>
                          ) : (
                            <span className="text-zinc-300">—</span>
                          )}
                        </td>
                        <td className="py-3 px-4 align-top text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedEmailLog(entry)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-blue-200 font-semibold rounded-md text-[10px] transition-colors shadow-xs bg-white hover:bg-blue-50 text-blue-700 cursor-pointer"
                          >
                            <Eye size={11} />
                            View
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadEmailLogPDF(entry)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-zinc-200 font-semibold rounded-md text-[10px] transition-colors shadow-xs bg-white hover:bg-zinc-50 text-zinc-700 cursor-pointer"
                          >
                            <FileText size={11} className="text-zinc-500" />
                            PDF
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {!isLoadingEmailLogs && emailLogsTotal > emailLogsPerPage && (
              <div className="flex items-center justify-between border-t border-zinc-100 px-6 md:px-8 py-4">
                <button
                  type="button"
                  onClick={() => fetchEmailLogs(Math.max(emailLogsPage - 1, 1))}
                  disabled={emailLogsPage === 1}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border border-zinc-200 rounded-lg bg-white hover:bg-zinc-50 disabled:opacity-50 text-zinc-700 shadow-xs transition-colors cursor-pointer"
                >
                  <ChevronLeft size={14} /> Previous
                </button>
                <span className="text-xs text-zinc-500 font-semibold bg-zinc-50 px-3 py-1.5 rounded-md border border-zinc-200/50">
                  Page {emailLogsPage} of {Math.ceil(emailLogsTotal / emailLogsPerPage)} — {emailLogsTotal} email{emailLogsTotal === 1 ? '' : 's'}
                </span>
                <button
                  type="button"
                  onClick={() => fetchEmailLogs(Math.min(emailLogsPage + 1, Math.ceil(emailLogsTotal / emailLogsPerPage)))}
                  disabled={emailLogsPage === Math.ceil(emailLogsTotal / emailLogsPerPage)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border border-zinc-200 rounded-lg bg-white hover:bg-zinc-50 disabled:opacity-50 text-zinc-700 shadow-xs transition-colors cursor-pointer"
                >
                  Next <ChevronRight size={14} />
                </button>
              </div>
            )}
          </div>
          </div>
        )}

        {statusPopover && (() => {
          const e = statusPopover.entry
          const isFailure = FAILURE_DELIVERY_STATUSES.has(e.deliveryStatus)
          const reason = explainDeliveryFailure(e.deliveryStatus, e.deliveryDetail)
          const original = cleanDeliveryDetail(e.deliveryDetail)
          return (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setStatusPopover(null)} />
              <div
                className="fixed z-50 w-[340px] max-w-[calc(100vw-16px)] bg-white border border-zinc-200 rounded-xl shadow-xl p-4 text-xs"
                style={{ top: statusPopover.top, left: statusPopover.left }}
              >
                <div className="flex items-center justify-between mb-3">
                  <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold border ${DELIVERY_STATUS_STYLE[e.deliveryStatus] || 'bg-zinc-100 text-zinc-500 border-zinc-200'}`}>
                    {(e.deliveryStatus || 'unknown').toUpperCase()}
                  </span>
                  <button type="button" onClick={() => setStatusPopover(null)} className="text-zinc-400 hover:text-zinc-800 cursor-pointer">
                    <X size={14} />
                  </button>
                </div>

                <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">Reason</p>
                <p className={`font-medium leading-relaxed ${isFailure ? 'text-red-700' : 'text-zinc-800'}`}>
                  {reason || DELIVERY_STATUS_HINT[e.deliveryStatus] || 'No further detail from the provider.'}
                </p>

                {original && (
                  <>
                    <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mt-3 mb-1">Original message</p>
                    <p className="font-mono text-[10px] text-zinc-600 bg-zinc-50 border border-zinc-100 rounded-md p-2 break-words">
                      {original}
                    </p>
                  </>
                )}

                {e.statusUpdatedAt && (
                  <p className="text-[10px] text-zinc-400 mt-3">
                    Updated {new Date(e.statusUpdatedAt).toLocaleString('en-US', { timeZone: 'America/New_York' })} EST
                  </p>
                )}
              </div>
            </>
          )
        })()}

        {selectedEmailLog && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg relative flex flex-col" style={{ maxHeight: '90vh' }}>
              <button
                onClick={() => setSelectedEmailLog(null)}
                className="absolute top-4 right-4 z-10 text-zinc-400 hover:text-zinc-800 transition-colors p-1 bg-white/90 backdrop-blur-sm rounded-full shadow-sm border border-zinc-200"
              >
                <X size={20} />
              </button>

              <div className="overflow-y-auto flex-1 p-6 md:p-8">
                <div className="flex items-center justify-between mb-6 border-b border-zinc-100 pb-4">
                  <h2 className="text-lg font-bold text-zinc-900">Email Data Used</h2>
                  <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold border ${selectedEmailLog.type === 'reminder' ? 'bg-amber-50 text-amber-700 border-amber-200' : selectedEmailLog.type === 'refund' ? 'bg-sky-50 text-sky-700 border-sky-200' : selectedEmailLog.type === 'query' ? 'bg-purple-50 text-purple-700 border-purple-200' : selectedEmailLog.type === 'survey' ? 'bg-indigo-50 text-indigo-700 border-indigo-200' : 'bg-green-50 text-green-700 border-green-200'}`}>
                    {selectedEmailLog.type === 'reminder' ? 'REMINDER' : selectedEmailLog.type === 'refund' ? 'REFUND' : selectedEmailLog.type === 'query' ? 'QUERY' : selectedEmailLog.type === 'survey' ? 'SURVEY' : 'RECEIPT'}
                  </span>
                </div>

                <div className="space-y-3 text-sm">
                  {[
                    ['Sent at', selectedEmailLog.sentAt ? new Date(selectedEmailLog.sentAt).toLocaleString('en-US', { timeZone: 'America/New_York' }) + ' EST' : 'N/A'],
                    ['Subject', selectedEmailLog.subject],
                    ['Recipient email', selectedEmailLog.toEmail],
                    ['Customer name', selectedEmailLog.customerName],
                    ['Order ID', selectedEmailLog.orderId],
                    ['Plan details', selectedEmailLog.planDetails],
                    ['Amount (USD)', selectedEmailLog.type !== 'query' && selectedEmailLog.type !== 'survey' && selectedEmailLog.amountUSD !== undefined && selectedEmailLog.amountUSD !== null ? `$${Number(selectedEmailLog.amountUSD).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : undefined],
                    ['Trigger', selectedEmailLog.trigger],
                    ['Record ID', selectedEmailLog._id],
                  ].map(([label, value]) => (
                    <div key={label} className="flex justify-between gap-4 border-b border-zinc-50 pb-2">
                      <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider shrink-0 pt-0.5">{label}</span>
                      <span className="font-medium text-zinc-800 text-right break-words">{value || <span className="text-zinc-300 italic">Not provided</span>}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="p-4 border-t border-zinc-100 flex justify-end gap-2">
                <button
                  onClick={() => downloadEmailLogPDF(selectedEmailLog)}
                  className="inline-flex items-center gap-1.5 px-5 py-2 border border-zinc-200 text-zinc-700 font-semibold rounded-lg hover:bg-zinc-50 transition-colors shadow-sm text-sm cursor-pointer"
                >
                  <FileText size={14} />
                  Download PDF
                </button>
                <button
                  onClick={() => setSelectedEmailLog(null)}
                  className="px-5 py-2 bg-zinc-900 text-white font-semibold rounded-lg hover:bg-zinc-800 transition-colors shadow-sm text-sm cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Tab 4: Bulk Email from spreadsheet */}
        {activeTab === 'bulk' && (
          <div className="space-y-6">
            <div className="bg-white border border-zinc-200 rounded-xl shadow-xs p-6 md:p-8 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-zinc-900 flex items-center gap-2">
                    <Users size={16} className="text-zinc-400" />
                    Bulk Email from Spreadsheet
                  </h2>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Upload an .xlsx/.csv of recipients and send them all a receipt or renewal reminder.
                  </p>
                </div>
                <a
                  href="/templates/bulk-email-template.xlsx"
                  download
                  className="shrink-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 border border-zinc-200 font-semibold rounded-lg text-xs text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                >
                  <Download size={13} /> Download template
                </a>
              </div>

              {/* Email type */}
              <div className="bg-zinc-50 rounded-lg p-4 border border-zinc-200">
                <label className="block mb-2 font-medium text-xs text-zinc-500 uppercase tracking-wider">Email Type</label>
                <div className="flex bg-white rounded-md border border-zinc-200 p-1">
                  <button
                    type="button"
                    onClick={() => { setBulkType('failed'); setBulkResult(null) }}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors cursor-pointer ${bulkType === 'failed' ? 'bg-amber-500 text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Payment Reminder
                  </button>
                  <button
                    type="button"
                    onClick={() => { setBulkType('success'); setBulkResult(null) }}
                    className={`flex-1 text-xs font-semibold py-2 rounded transition-colors cursor-pointer ${bulkType === 'success' ? 'bg-[#2ca01c] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                  >
                    Payment Receipt
                  </button>
                </div>
                <p className="text-[10px] text-zinc-500 mt-2 leading-relaxed">
                  {bulkType === 'failed'
                    ? 'Reminders show Plan: Monthly, the product under "Affected subscriptions", and a cancellation date one day after the billing date.'
                    : 'Receipts use the billing date as the payment date and include the license number if present.'}
                </p>
                <label className="flex items-center gap-2 mt-3 pt-3 border-t border-zinc-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skipRecentDuplicates}
                    onChange={(e) => setSkipRecentDuplicates(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-zinc-300 text-amber-500 focus:ring-amber-400 cursor-pointer"
                  />
                  <span className="text-[11px] font-medium text-zinc-700">
                    Skip recipients already sent this same email within the last 7 days
                  </span>
                </label>
              </div>

              {/* STRIPE CURRENTLY DISABLED — bulk had a Shopify Subscription / Stripe toggle
                  here for "Update now" links; with Stripe off, Shopify Subscription is the
                  only gateway again so the picker is hidden rather than shown with one option.
              {bulkType === 'failed' && (
                <div className="bg-amber-50/60 rounded-lg p-4 border border-amber-200">
                  <label className="block mb-2 font-medium text-xs text-amber-700 uppercase tracking-wider">"Update now" button link</label>
                  <div className="flex bg-white rounded-md border border-zinc-200 p-1">
                    <button
                      type="button"
                      onClick={() => { setBulkGateway('shopifySubscription'); setBulkResult(null) }}
                      className={`flex-1 text-xs font-semibold py-2 rounded transition-colors cursor-pointer ${bulkGateway === 'shopifySubscription' ? 'bg-emerald-600 text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                    >
                      Shopify Subscription
                    </button>
                    <button
                      type="button"
                      onClick={() => { setBulkGateway('stripe'); setBulkResult(null) }}
                      className={`flex-1 text-xs font-semibold py-2 rounded transition-colors cursor-pointer ${bulkGateway === 'stripe' ? 'bg-[#635bff] text-white shadow-sm' : 'text-zinc-600 hover:bg-zinc-50'}`}
                    >
                      Stripe
                    </button>
                  </div>
                  <p className="text-[10px] text-amber-700/80 mt-2 leading-relaxed">
                    {bulkGateway === 'stripe'
                      ? 'Every row\'s "Update now" link will open a real Stripe checkout for that row\'s exact amount and product.'
                      : 'Every row\'s "Update now" link will open a real Shopify recurring checkout, same as before.'}
                  </p>
                </div>
              )}
              */}

              {/* File input */}
              <div>
                <label className="block mb-1.5 font-semibold text-xs text-zinc-900">Recipient file (.xlsx or .csv)</label>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) handleBulkFile(f) }}
                  className="block w-full text-xs text-zinc-600 file:mr-3 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-zinc-900 file:text-white hover:file:bg-zinc-800 file:cursor-pointer cursor-pointer border border-zinc-200 rounded-md p-2"
                />
                {bulkFileName && !bulkParseErrors.length && (
                  <p className="text-[11px] text-zinc-500 mt-1.5">
                    <span className="font-semibold text-zinc-700">{bulkFileName}</span> — {bulkRows.length} row{bulkRows.length === 1 ? '' : 's'} loaded
                  </p>
                )}
                {bulkParseErrors.map((e, i) => (
                  <p key={i} className="text-[11px] text-red-600 mt-1.5 flex items-start gap-1.5">
                    <AlertCircle size={13} className="shrink-0 mt-px" /> {e}
                  </p>
                ))}
              </div>

              {/* Preview */}
              {bulkRows.length > 0 && (
                <div className="border border-zinc-200 rounded-lg overflow-hidden">
                  <div className="bg-zinc-50 px-3 py-2 border-b border-zinc-200 flex items-center justify-between">
                    <span className="text-[11px] font-bold text-zinc-700 uppercase tracking-wider">Preview</span>
                    <span className="text-[10px] text-zinc-500">
                      {isCheckingBulkHistory ? 'checking prior sends…' : `showing ${Math.min(bulkRows.length, 10)} of ${bulkRows.length}`}
                    </span>
                  </div>
                  <div className="overflow-x-auto max-h-72 overflow-y-auto">
                    <table className="w-full text-[11px] whitespace-nowrap">
                      <thead className="bg-white border-b border-zinc-100 sticky top-0">
                        <tr className="text-left text-zinc-500">
                          <th className="py-2 px-3 font-semibold">#</th>
                          <th className="py-2 px-3 font-semibold">Email</th>
                          <th className="py-2 px-3 font-semibold">Name</th>
                          <th className="py-2 px-3 font-semibold">Company</th>
                          <th className="py-2 px-3 font-semibold">Amount</th>
                          <th className="py-2 px-3 font-semibold">Due Date</th>
                          <th className="py-2 px-3 font-semibold">Cancellation</th>
                          <th className="py-2 px-3 font-semibold">Product</th>
                          <th className="py-2 px-3 font-semibold">Prior Send</th>
                        </tr>
                      </thead>
                      <tbody>
                        {bulkRows.slice(0, 10).map((r) => {
                          const prior = priorSendFor(r.email)
                          return (
                          <tr key={r.rowNumber} className="border-b border-zinc-50 last:border-0">
                            <td className="py-2 px-3 text-zinc-400">{r.rowNumber}</td>
                            <td className="py-2 px-3 font-medium text-zinc-900">{r.email || <span className="text-red-500">missing</span>}</td>
                            <td className="py-2 px-3 text-zinc-600">{`${r.firstName} ${r.lastName}`.trim() || '—'}</td>
                            <td className="py-2 px-3 text-zinc-600">{r.companyName || '—'}</td>
                            <td className="py-2 px-3 font-semibold text-[#2ca01c]">{r.amountDueUSD ? `$${r.amountDueUSD}` : <span className="text-red-500">missing</span>}</td>
                            <td className="py-2 px-3 text-zinc-600">{r.dueDate ? formatDateMMDDYYYY(r.dueDate) : <span className="text-red-500">missing</span>}</td>
                            <td className="py-2 px-3 text-zinc-600">{r.cancellationDate ? formatDateMMDDYYYY(r.cancellationDate) : <span className="text-red-500">missing</span>}</td>
                            <td className="py-2 px-3 text-zinc-600">
                              {r.product ? (
                                <>
                                  {r.product}
                                  {bulkType === 'failed' && !buildBulkUpdateLink(Number(r.amountDueUSD) || 0, r.product) && (
                                    <span className="block text-red-500 text-[10px] mt-0.5">no checkout link match — will be skipped</span>
                                  )}
                                </>
                              ) : <span className="text-red-500">missing</span>}
                            </td>
                            <td className="py-2 px-3">
                              {prior ? (
                                <>
                                  <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${prior.isRecent ? 'bg-red-100 text-red-700' : 'bg-zinc-100 text-zinc-600'}`}>
                                    {prior.isRecent && <AlertCircle size={11} />}
                                    {bulkType === 'failed' ? 'Reminder' : 'Receipt'} sent {prior.label}
                                  </span>
                                  {prior.isRecent && skipRecentDuplicates && (
                                    <span className="block text-red-500 text-[10px] mt-0.5">will be skipped</span>
                                  )}
                                </>
                              ) : <span className="text-zinc-300">—</span>}
                            </td>
                          </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Actions. Confirmation is rendered inline rather than via window.confirm(),
                  which some embedded/sandboxed browser contexts suppress — there it returns
                  false and the click silently does nothing. */}
              {bulkRows.length > 0 && !bulkConfirming && (
                <div className="flex flex-col sm:flex-row gap-3">
                  <button
                    type="button"
                    disabled={bulkIsSending}
                    onClick={() => runBulkSend(true)}
                    className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 border border-zinc-200 font-bold rounded-lg text-xs text-zinc-700 hover:bg-zinc-50 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Eye size={14} /> {bulkIsSending ? 'Checking…' : 'Dry run (validate only)'}
                  </button>
                  <button
                    type="button"
                    disabled={bulkIsSending || bulkValidCount === 0}
                    onClick={() => setBulkConfirming(true)}
                    className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-lg text-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
                  >
                    <Upload size={14} /> {bulkIsSending ? 'Sending…' : `Send ${bulkValidCount} email${bulkValidCount === 1 ? '' : 's'}`}
                  </button>
                </div>
              )}

              {bulkConfirming && (
                <div className="border border-amber-300 bg-amber-50 rounded-lg p-4">
                  <p className="text-xs font-bold text-amber-900">
                    Send {bulkValidCount} real email{bulkValidCount === 1 ? '' : 's'} now?
                  </p>
                  <p className="text-[11px] text-amber-800 mt-1">
                    {bulkRows.length - bulkValidCount > 0
                      ? `${bulkRows.length - bulkValidCount} invalid row${bulkRows.length - bulkValidCount === 1 ? '' : 's'} will be skipped. `
                      : ''}
                    This cannot be undone.
                  </p>
                  {bulkRecentDuplicateCount > 0 && (
                    <p className="text-[11px] text-red-700 font-semibold mt-1.5 flex items-start gap-1.5">
                      <AlertCircle size={13} className="shrink-0 mt-px" />
                      {skipRecentDuplicates
                        ? `${bulkRecentDuplicateCount} recipient${bulkRecentDuplicateCount === 1 ? '' : 's'} already got this same email within the last 7 days — being skipped automatically.`
                        : `${bulkRecentDuplicateCount} recipient${bulkRecentDuplicateCount === 1 ? '' : 's'} already got this same email within the last 7 days — the "skip" checkbox is off, so they'll be emailed again.`}
                    </p>
                  )}
                  <div className="flex gap-2 mt-3">
                    <button
                      type="button"
                      disabled={bulkIsSending}
                      onClick={() => { setBulkConfirming(false); runBulkSend(false) }}
                      className="inline-flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-lg text-xs cursor-pointer disabled:opacity-50"
                    >
                      <Upload size={14} /> {bulkIsSending ? 'Sending…' : 'Yes, send them'}
                    </button>
                    <button
                      type="button"
                      disabled={bulkIsSending}
                      onClick={() => setBulkConfirming(false)}
                      className="px-4 py-2 border border-zinc-300 bg-white font-bold rounded-lg text-xs text-zinc-700 hover:bg-zinc-50 cursor-pointer disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {bulkIsSending && (
                <p className="text-[11px] text-zinc-500 text-center">
                  Sending is throttled to stay within Resend's rate limits — roughly {Math.ceil(bulkValidCount * 0.35)}s for {bulkValidCount} rows. Keep this tab open.
                </p>
              )}
            </div>

            {/* Results */}
            {bulkResult && (
              <div className="bg-white border border-zinc-200 rounded-xl shadow-xs p-6">
                <h3 className="font-semibold text-sm text-zinc-900 mb-3">
                  {bulkResult.dryRun ? 'Dry run results' : 'Send results'}
                </h3>
                <div className="flex flex-wrap gap-2 mb-4">
                  <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-green-50 text-green-700 border border-green-200">
                    {bulkResult.dryRun ? `${bulkResult.wouldSend} would send` : `${bulkResult.sent} accepted`}
                  </span>
                  {!bulkResult.dryRun && bulkResult.failed > 0 && (
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-red-50 text-red-700 border border-red-200">{bulkResult.failed} failed</span>
                  )}
                  {bulkResult.skipped > 0 && (
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200">{bulkResult.skipped} skipped</span>
                  )}
                </div>
                <div className="overflow-x-auto max-h-80 overflow-y-auto border border-zinc-100 rounded-lg">
                  <table className="w-full text-[11px]">
                    <thead className="bg-zinc-50 sticky top-0">
                      <tr className="text-left text-zinc-500">
                        <th className="py-2 px-3 font-semibold">Row</th>
                        <th className="py-2 px-3 font-semibold">Email</th>
                        <th className="py-2 px-3 font-semibold">Status</th>
                        <th className="py-2 px-3 font-semibold">Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bulkResult.results?.map((r: any) => (
                        <tr key={r.rowNumber} className="border-b border-zinc-50 last:border-0">
                          <td className="py-2 px-3 text-zinc-400">{r.rowNumber}</td>
                          <td className="py-2 px-3 text-zinc-800">{r.email || '—'}</td>
                          <td className="py-2 px-3">
                            <span
                              title={r.status === 'accepted' && !bulkResult.dryRun
                                ? 'Resend accepted it. Bounces show up in Sent Emails a few seconds later.' : ''}
                              className={`px-2 py-0.5 rounded-full text-[9px] font-bold ${
                              r.status === 'accepted' ? (bulkResult.dryRun
                                ? 'bg-green-50 text-green-700 border border-green-200'
                                : 'bg-blue-50 text-blue-700 border border-blue-200')
                              : r.status === 'failed' ? 'bg-red-50 text-red-700 border border-red-200'
                              : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>
                              {bulkResult.dryRun && r.status === 'accepted' ? 'WILL SEND' : r.status.toUpperCase()}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-zinc-500">{r.reason || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab: Settings */}
        {activeTab === 'settings' && (
          <div className="max-w-2xl space-y-6">
            <div className="bg-white border border-zinc-200 rounded-xl shadow-xs p-6 md:p-8">
              <div className="flex items-center gap-2 mb-1">
                <Mail size={16} className="text-[#2ca01c]" />
                <h2 className="text-base font-bold text-zinc-900">Email Delivery Provider</h2>
              </div>
              <p className="text-sm text-zinc-500 mb-5">Which provider handles all sends — manual, bulk, and order-triggered.</p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => switchEmailProvider('msg91')}
                  disabled={isSwitchingProvider || emailProvider === null}
                  className={`flex-1 text-left px-4 py-3 rounded-lg border-2 transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${emailProvider === 'msg91' ? 'border-[#2ca01c] bg-[#2ca01c]/5' : 'border-zinc-200 hover:border-zinc-300'}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-sm text-zinc-900">MSG91</span>
                    {emailProvider === 'msg91' && <CheckCircle size={16} className="text-[#2ca01c]" />}
                  </div>
                  <p className="text-xs text-zinc-500 mt-0.5">Approved transactional templates, live account verified 2026-10-15.</p>
                </button>
                <button
                  onClick={() => switchEmailProvider('postal')}
                  disabled={isSwitchingProvider || emailProvider === null}
                  className={`flex-1 text-left px-4 py-3 rounded-lg border-2 transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${emailProvider === 'postal' ? 'border-[#2ca01c] bg-[#2ca01c]/5' : 'border-zinc-200 hover:border-zinc-300'}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-sm text-zinc-900">Postal</span>
                    {emailProvider === 'postal' && <CheckCircle size={16} className="text-[#2ca01c]" />}
                  </div>
                  <p className="text-xs text-zinc-500 mt-0.5">Our own self-hosted mail server.</p>
                </button>
              </div>
              {emailProvider === null && <p className="text-xs text-zinc-400 mt-3">Loading current setting…</p>}
            </div>

            <div className="bg-white border border-zinc-200 rounded-xl shadow-xs p-6 md:p-8">
              <div className="flex items-start justify-between gap-6">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <ShieldCheck size={16} className="text-[#2ca01c]" />
                    <h2 className="text-base font-bold text-zinc-900">Checkout Email OTP Step</h2>
                  </div>
                  <p className="text-sm text-zinc-500 max-w-md">
                    Customers verify their email with a one-time code before reaching checkout. Turn this off to skip
                    straight from the password step to order summary — use if MSG91 is down, the wallet is empty, or
                    customers are getting wrongly throttle-blocked.
                  </p>
                </div>
                <Switch
                  checked={otpStepEnabled === true}
                  onChange={(next) => toggleOtpStep(next)}
                  disabled={isTogglingOtp || otpStepEnabled === null}
                  loading={isTogglingOtp}
                />
              </div>
              {otpStepEnabled === false && (
                <div className="mt-4 flex items-center gap-2 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  <ShieldAlert size={14} className="shrink-0" />
                  OTP step is currently disabled — all customers skip straight to checkout.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

const MobileLogCard = ({ log, downloadPDF }: { log: any, downloadPDF: (log: any) => void }) => {
  const [expanded, setExpanded] = useState(false);

  if (log.logType === 'user_session') {
    return (
      <div className="bg-white border border-blue-200 rounded-xl p-5 shadow-xs hover:border-blue-300 transition-colors">
        <div className="flex justify-between items-start cursor-pointer group" onClick={() => setExpanded(!expanded)}>
          <div>
            <span className="text-[9px] uppercase font-bold text-blue-400 block tracking-wider">
              {formatDateMMDDYYYY(log.agreedTimestamp, 'America/New_York')} at {new Date(log.agreedTimestamp).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' })} EST
            </span>
            <h4 className="font-semibold text-blue-900 text-base mt-0.5">Activity Session</h4>
            <p className="text-xs text-zinc-500 font-medium">{log.email || log.ipAddress}</p>
          </div>
          <div className="flex flex-col items-end gap-1.5">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-blue-50 text-blue-700 border border-blue-200 mb-1">
              Tracked
            </span>
            {log.paymentGateway === 'Authorize.net' && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                AUTH.NET
              </span>
            )}
            {log.paymentGateway === 'Stripe' && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                STRIPE
              </span>
            )}
            {log.paymentGateway === 'Online Payment' && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-violet-50 text-violet-700 border border-violet-200">
                MANUAL
              </span>
            )}
            {log.paymentGateway === 'Shopify' && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-green-50 text-green-700 border border-green-200">
                SHOPIFY
              </span>
            )}
            {log.paymentGateway === 'Shopify Subscription' && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                SUBSCRIPTION
              </span>
            )}
            {log.amount ? (
              <div className="text-sm font-extrabold text-blue-700">
                ${Number(log.amount).toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </div>
            ) : null}
          </div>
        </div>
        {expanded && (
           <div className="mt-4 border-t border-blue-100 pt-4 space-y-3 animate-in fade-in duration-200">
              {log.events && log.events.map((evt: any, i: number) => (
                <div key={i} className="flex justify-between items-center text-xs">
                  <span className="font-bold text-blue-800 bg-blue-50 px-2 py-0.5 rounded border border-blue-100 uppercase text-[9px]">{formatEventLabel(evt.event)}</span>
                  <div className="flex items-center justify-between mt-1">
                  <span className="text-zinc-500">{new Date(evt.timestamp).toLocaleTimeString('en-US', { timeZone: 'America/New_York' })} EST</span>
                </div>
                </div>
              ))}
           </div>
        )}
      </div>
    )
  }

  return (
    <div className="bg-white border border-zinc-200 rounded-xl p-5 shadow-xs hover:border-zinc-300 transition-colors">
      {/* Header block (Always Visible) */}
      <div 
        className="flex justify-between items-start cursor-pointer group" 
        onClick={() => setExpanded(!expanded)}
      >
        <div>
          <div className="font-semibold text-emerald-800 flex items-center gap-2 mt-0.5">
            <CheckCircle size={14} className="text-emerald-600" />
            {formatDateMMDDYYYY(log.agreedTimestamp, 'America/New_York')} at {new Date(log.agreedTimestamp).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' })} EST
          </div>
          <h4 className="font-semibold text-zinc-900 text-base mt-0.5 group-hover:text-[#2ca01c] transition-colors">{log.firstName} {log.lastName}</h4>
          <p className="text-xs text-zinc-500 font-medium">{log.email}</p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          {log.status === 'Completed' ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-green-50 text-green-700 border border-green-200">
              Completed
            </span>
          ) : log.status === 'Failed' ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-red-50 text-red-700 border border-red-200">
              Failed
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
              Pending
            </span>
          )}
          <div className="text-sm font-extrabold text-[#2ca01c]">
            ${log.amountUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>
      </div>

      {/* Expanded Content */}
      {expanded && (
        <div className="mt-4 border-t border-zinc-100 pt-4 space-y-4 animate-in fade-in duration-200">
          {/* Plan Summary */}
          <div className="text-[11px] text-zinc-600 bg-zinc-50 p-2.5 border border-zinc-200/50 rounded-lg leading-relaxed">
            <span className="font-bold text-zinc-700 block text-[9px] uppercase tracking-wider mb-1">Plan Details</span>
            {log.planDetails}
            <div className="mt-2 pt-2 border-t border-zinc-200/50 flex justify-between items-center">
              <div>
                <span className="text-[9px] uppercase font-bold text-zinc-400 tracking-wider">Gateway</span>
                <div className="text-[11px] font-semibold text-zinc-800 mt-0.5">{log.paymentGateway || log.gateway || 'Whop'}</div>
              </div>
              {log.companyName && (
                <div className="text-right">
                  <span className="text-[9px] uppercase font-bold text-zinc-400 tracking-wider">Company</span>
                  <div className="text-[11px] font-semibold text-purple-700 mt-0.5">{log.companyName}</div>
                </div>
              )}
            </div>
            {log.paymentMethodLabel && (
              <div className="mt-2 pt-2 border-t border-zinc-200/50">
                <span className="text-[9px] uppercase font-bold text-zinc-400 tracking-wider">Payment Method</span>
                <div className="text-[11px] font-semibold text-zinc-800 mt-0.5 inline-flex items-center gap-1">
                  💳 {log.paymentMethodLabel}
                </div>
              </div>
            )}
          </div>

          {/* Billing Address */}
          {log.address && (
            <div className="bg-zinc-50/50 p-3 rounded-lg border border-zinc-200/50 leading-relaxed">
              <span className="font-bold text-zinc-700 block text-[9px] uppercase tracking-wider mb-1">Billing Address</span>
              <p className="text-xs text-zinc-600">
                {log.address}, {log.city}, {log.state} {log.zipCode}, {log.country}
              </p>
            </div>
          )}

          {/* Billing History (subscription groups only) */}
          {log.charges && log.charges.length > 1 && (
            <div className="bg-zinc-50 p-3 rounded-lg border border-zinc-200/50">
              <span className="font-bold text-zinc-700 block text-[9px] uppercase tracking-wider mb-2">
                Billing History ({log.charges.length} payments · ${log.totalCollectedUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} total)
              </span>
              <div className="space-y-1.5">
                {log.charges.map((charge: any, i: number) => (
                  <div key={charge._id || i} className="flex justify-between items-center text-[11px] bg-white px-2 py-1.5 rounded-md border border-zinc-100">
                    <span className="text-zinc-500 font-medium">
                      {formatDateMMDDYYYY(charge.paidAt || charge.createdAt, 'America/New_York')}
                    </span>
                    <span className="font-bold text-[#2ca01c]">
                      ${Number(charge.amountUSD).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                    <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${charge.status === 'Completed' ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>
                      {charge.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Device fingerprint */}
          <div className="grid grid-cols-2 gap-3 pt-1 text-xs">
            <div>
              <span className="text-[9px] uppercase font-bold text-zinc-400 tracking-wider block">Network IP</span>
              <span className="font-bold text-zinc-900 font-mono bg-zinc-100 px-1.5 py-0.5 rounded inline-block mt-0.5">IP: {log.ipAddress}</span>
            </div>
            <div>
              <span className="text-[9px] uppercase font-bold text-zinc-400 tracking-wider block">Device / Browser</span>
              <span className="text-zinc-900 font-semibold block mt-1">{log.deviceType || 'Desktop'} / {log.browser || 'Unknown'}</span>
            </div>
          </div>
          


          {/* Action */}
          <div className="pt-2">
            <button
              onClick={(e) => { e.stopPropagation(); downloadPDF(log); }}
              disabled={log.status !== 'Completed'}
              className={`w-full flex items-center justify-center gap-2 py-2.5 font-bold rounded-lg text-xs transition-colors border border-zinc-950/10 shadow-sm ${log.status === 'Completed' ? 'bg-zinc-900 hover:bg-zinc-800 text-zinc-50 cursor-pointer' : 'bg-zinc-100 text-zinc-400 cursor-not-allowed'}`}
            >
              <FileText size={14} />
              {log.status === 'Completed' ? 'Download PDF Receipt' : 'Awaiting Payment'}
            </button>
          </div>
        </div>
      )}

      {/* Toggle Indicator */}
      <div 
        className="mt-3 flex items-center justify-center gap-1.5 border-t border-zinc-50 pt-3 cursor-pointer text-[10px] font-bold text-zinc-400 hover:text-zinc-600 uppercase tracking-wider transition-colors"
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? (
           <><ChevronUp size={12} /> View Less</>
        ) : (
           <><ChevronDown size={12} /> View Details</>
        )}
      </div>
    </div>
  );
};
