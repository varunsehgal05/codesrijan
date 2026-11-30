import nodemailer from 'nodemailer';
import crypto from 'crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

// Helper to sanitize recipient for diagnostic logs
const maskEmail = (email) => {
    if (!email || typeof email !== 'string' || !email.includes('@')) return 'unknown';
    const [user, domain] = email.split('@');
    return `${user.slice(0, 2)}***@${domain}`;
};

const escapeHtml = (str) => String(str || '').replace(/[&<>'"]/g, (tag) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[tag] || tag));

// Singleton / Test Hooks
let customTransporter = null;
let customAppsScriptDispatcher = null;
let customDnsResolver = null;

/**
 * Allows automated test suites to inject a mocked transporter, Apps Script dispatcher, or DNS resolver
 */
export const setTestTransporter = (mock) => {
    customTransporter = mock;
};

export const setTestAppsScriptDispatcher = (mockFn) => {
    customAppsScriptDispatcher = mockFn;
};

export const setTestDnsResolver = (mockFn) => {
    customDnsResolver = mockFn;
};

/**
 * Dynamically resolves an SMTP hostname to an IPv4 A record so platforms without
 * outbound IPv6 routing (such as Render) never fail with ENETUNREACH on AAAA records.
 */
export const resolveSmtpIpv4Host = async (smtpHost, resolver = customDnsResolver || dns.resolve4) => {
    const cleanHost = String(smtpHost || 'smtp.gmail.com').trim();
    if (net.isIPv4(cleanHost)) {
        return cleanHost;
    }
    const records = await resolver(cleanHost);
    const validIpv4 = Array.isArray(records) ? records.find((ip) => net.isIPv4(String(ip).trim())) : null;
    if (!validIpv4) {
        throw new Error(`No IPv4 A record found for SMTP host: ${cleanHost}`);
    }
    return String(validIpv4).trim();
};

export const createSmtpTransportOptions = (smtpHost, ipv4Host, port, user, pass) => ({
    host: ipv4Host,
    port,
    secure: port === 465,
    auth: {
        user: user.trim(),
        pass: pass.trim().replace(/\s+/g, '')
    },
    tls: {
        servername: smtpHost,
        minVersion: 'TLSv1.2'
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
});

// Only server configuration chooses the destination and review link.
export const sendPaymentReviewNotification = async (registration, eventName, registrationName) => {
    const to = process.env.ADMIN_NOTIFICATION_EMAIL?.trim();
    try {
        if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { success: false };
        const base = new URL(process.env.FRONTEND_URL);
        if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password) return { success: false };
        return await dispatchViaAppsScript('payment_review_notification', to, {
            eventName,
            registrationName,
            registrationReference: registration.id,
            feeAmount: registration.feeAmount,
            currency: registration.currency,
            transactionReference: registration.transactionReference,
            submittedAt: new Date(registration.paymentSubmittedAt).toISOString(),
            reviewUrl: new URL('/admin/payments', base).href
        }) || { success: false };
    } catch {
        return { success: false };
    }
};

/**
 * Builds an IPv4-resolved Nodemailer SMTP transporter preserving TLS servername verification
 */
const getTransporter = async () => {
    if (customTransporter) return customTransporter;

    const user = process.env.GMAIL_USER || process.env.EMAIL_USER;
    const pass = process.env.GMAIL_APP_PASSWORD || process.env.EMAIL_PASS;

    if (!user || !pass) {
        return null;
    }

    const port = parseInt(process.env.SMTP_PORT || '465', 10);
    const smtpHost = (process.env.SMTP_HOST || 'smtp.gmail.com').trim();
    const ipv4Host = await resolveSmtpIpv4Host(smtpHost);

    return nodemailer.createTransport(createSmtpTransportOptions(smtpHost, ipv4Host, port, user, pass));
};

const getSenderIdentity = () => {
    const from = process.env.EMAIL_FROM || process.env.GMAIL_USER || process.env.EMAIL_USER;
    if (from && from.includes('<')) return from;
    if (from) return `CodeSrijan <${from.trim()}>`;
    return 'CodeSrijan <codesrijan@gmail.com>';
};

/**
 * Dispatches email via authenticated Google Apps Script Web App HTTPS Relay
 * Avoids outbound SMTP port blocking on Render Free ($0 cost)
 */
export const dispatchViaAppsScript = async (template, to, data = {}) => {
    if (customAppsScriptDispatcher) {
        return await customAppsScriptDispatcher(template, to, data);
    }

    const scriptUrl = process.env.APPS_SCRIPT_URL;
    const secret = process.env.APPS_SCRIPT_SECRET || process.env.CODESRIJAN_RELAY_SECRET;

    if (!scriptUrl || !secret) {
        return null; // Not configured
    }

    try {
        const timestamp = Date.now();
        const nonce = crypto.randomBytes(16).toString('hex');
        const cleanTo = (to || '').trim();
        const cleanTemplate = (template || '').trim();

        const messageToSign = `${timestamp}.${nonce}.${cleanTemplate}.${cleanTo}.${JSON.stringify(data)}`;
        const signature = crypto.createHmac('sha256', secret).update(messageToSign).digest('hex');

        const payload = {
            auth: {
                timestamp,
                nonce,
                signature
            },
            template: cleanTemplate,
            to: cleanTo,
            data
        };

        const response = await fetch(scriptUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'User-Agent': 'CodeSrijan-Backend-Relay/1.0'
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(20000)
        });

        let resData = null;
        try {
            resData = await response.json();
        } catch {
            resData = null;
        }

        if (response.ok && resData && resData.success) {
            console.log('[APPS SCRIPT RELAY] Email dispatched to %s via MailApp (Quota remaining: %s)', maskEmail(to), resData.remainingQuota ?? 'N/A');
            return {
                success: true,
                provider: 'apps_script',
                messageId: `apps-script-${resData.timestamp || timestamp}`,
                remainingQuota: resData.remainingQuota
            };
        } else {
            const rawErr = resData && typeof resData.error === 'string' ? resData.error : `Relay HTTP ${response.status} rejected request`;
            const errStr = rawErr.replace(/[\r\n]+/g, ' ').slice(0, 160);
            const errCode = resData && typeof resData.code === 'string' ? resData.code : undefined;
            const effectiveStatus = resData && typeof resData.statusCode === 'number' ? resData.statusCode : response.status;
            console.error('[APPS SCRIPT RELAY FAULT] HTTP %s (%s) for %s: %s', effectiveStatus, errCode || 'REJECTED', maskEmail(to), errStr);
            return {
                success: false,
                provider: 'apps_script',
                status: effectiveStatus,
                code: errCode,
                error: errStr
            };
        }
    } catch (err) {
        console.error('[APPS SCRIPT RELAY FAULT] HTTP call to Apps Script failed for %s', maskEmail(to));
        return {
            success: false,
            error: 'Apps Script relay failure'
        };
    }
};

/**
 * Dispatches 6-digit OTP verification email
 * Prioritizes Google Apps Script Relay (port-free HTTPS), falls back to Gmail SMTP
 */
export const sendVerificationEmail = async (to, code) => {
    // 1. Try Google Apps Script HTTPS Relay if configured
    if (process.env.APPS_SCRIPT_URL || customAppsScriptDispatcher) {
        const relayResult = await dispatchViaAppsScript('verification_otp', to, { code });
        if (relayResult) return relayResult;
    }

    // 2. Fall back to Gmail SMTP via Nodemailer
    const htmlContent = `
        <table cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color: #0B0F14; padding: 40px 20px; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;">
            <tr>
                <td align="center">
                    <table cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width: 600px; background-color: #121A26; border: 2px solid #223249; border-radius: 8px; overflow: hidden;">
                        <tr>
                            <td style="background-color: #182334; border-bottom: 2px solid #223249; padding: 24px; text-align: center;">
                                <h1 style="margin: 0; color: #F4F7FB; font-size: 24px; font-weight: 900; letter-spacing: 3px; font-family: monospace;">CODESRIJAN</h1>
                                <p style="margin: 8px 0 0 0; color: #22D3EE; font-size: 11px; font-family: monospace; letter-spacing: 2px;">IDENTITY_VERIFICATION_PROTOCOL</p>
                            </td>
                        </tr>
                        <tr>
                            <td style="padding: 40px 32px;">
                                <h2 style="margin: 0 0 16px 0; color: #F4F7FB; font-size: 18px; font-weight: 700; text-transform: uppercase;">Incoming Verification Transmission</h2>
                                <p style="margin: 0 0 24px 0; color: #A9B5C5; font-size: 15px; line-height: 1.6;">
                                    This address was registered on the CodeSrijan Mainframe. To confirm authorization and finalize your operative account, input your secure 6-digit passkey:
                                </p>
                                <table cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color: #0B0F14; border: 2px dashed #7C3AED; border-radius: 6px;">
                                    <tr>
                                        <td align="center" style="padding: 28px;">
                                            <p style="margin: 0 0 8px 0; color: #A9B5C5; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 2px;">Secure Passkey</p>
                                            <h1 style="margin: 0; color: #22D3EE; font-size: 44px; font-family: monospace; font-weight: 900; letter-spacing: 10px;">${code}</h1>
                                        </td>
                                    </tr>
                                </table>
                                <p style="margin: 24px 0 0 0; color: #64748B; font-size: 13px; line-height: 1.5;">
                                    This verification passkey will expire in <strong>15 minutes</strong> and can only be used once. Never disclose this transmission to anyone.
                                </p>
                            </td>
                        </tr>
                        <tr>
                            <td style="background-color: #0B0F14; border-top: 1px solid #223249; padding: 20px; text-align: center;">
                                <p style="margin: 0; color: #64748B; font-size: 12px; font-family: monospace;">If you did not initiate this sequence, you may safely ignore this email.</p>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    `;

    const transporter = await getTransporter();
    if (!transporter) {
        console.warn('[EMAIL SERVICE WARNING] No email provider configured (APPS_SCRIPT_URL or Gmail credentials missing). Email held.');
        return {
            success: false,
            error: 'Email unconfigured: Set APPS_SCRIPT_URL & APPS_SCRIPT_SECRET or GMAIL_USER & GMAIL_APP_PASSWORD.'
        };
    }

    try {
        const info = await transporter.sendMail({
            from: getSenderIdentity(),
            to,
            subject: 'CodeSrijan [IDENTITY VERIFICATION PASSKEY]',
            html: htmlContent
        });

        console.log('[SECURE COMMS] Verification email accepted by Gmail SMTP for %s. Message ID: %s', maskEmail(to), info.messageId);
        return { success: true, messageId: info.messageId };
    } catch (e) {
        console.error('[SECURE COMMS FAULT] Gmail SMTP error sending to %s: %s', maskEmail(to), e.message);
        return { success: false, error: e.message || 'SMTP transmission failure' };
    }
};

/**
 * Dispatches password recovery link
 */
export const sendPasswordResetEmail = async (to, resetLink) => {
    // 1. Try Google Apps Script HTTPS Relay
    if (process.env.APPS_SCRIPT_URL || customAppsScriptDispatcher) {
        const relayResult = await dispatchViaAppsScript('password_reset', to, { resetLink });
        if (relayResult) return relayResult;
    }

    // 2. Fall back to Gmail SMTP
    const htmlContent = `
        <table cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color: #0B0F14; padding: 40px 20px; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;">
            <tr>
                <td align="center">
                    <table cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width: 600px; background-color: #121A26; border: 2px solid #223249; border-radius: 8px; overflow: hidden;">
                        <tr>
                            <td style="background-color: #182334; border-bottom: 2px solid #223249; padding: 24px; text-align: center;">
                                <h1 style="margin: 0; color: #F4F7FB; font-size: 24px; font-weight: 900; letter-spacing: 3px; font-family: monospace;">CODESRIJAN</h1>
                                <p style="margin: 8px 0 0 0; color: #7C3AED; font-size: 11px; font-family: monospace; letter-spacing: 2px;">PASSWORD_RECOVERY_PROTOCOL</p>
                            </td>
                        </tr>
                        <tr>
                            <td style="padding: 40px 32px;">
                                <h2 style="margin: 0 0 16px 0; color: #F4F7FB; font-size: 18px; font-weight: 700; text-transform: uppercase;">Password Reset Request</h2>
                                <p style="margin: 0 0 24px 0; color: #A9B5C5; font-size: 15px; line-height: 1.6;">
                                    A password reset sequence was initiated for your CodeSrijan account. Click the button below to configure a new password:
                                </p>
                                <table cellpadding="0" cellspacing="0" border="0" width="100%" style="margin: 24px 0;">
                                    <tr>
                                        <td align="center">
                                            <a href="${resetLink}" target="_blank" style="background-color: #7C3AED; color: #F4F7FB; font-weight: 800; text-transform: uppercase; text-decoration: none; padding: 14px 28px; border-radius: 4px; display: inline-block; font-size: 15px; letter-spacing: 1px;">
                                                Reset Password
                                            </a>
                                        </td>
                                    </tr>
                                </table>
                                <p style="margin: 24px 0 0 0; color: #64748B; font-size: 13px; line-height: 1.5; word-break: break-all;">
                                    Or copy and paste this link into your browser:<br/>
                                    <span style="color: #22D3EE;">${resetLink}</span>
                                </p>
                                <p style="margin: 16px 0 0 0; color: #64748B; font-size: 12px;">
                                    This link expires in <strong>60 minutes</strong>. If you did not request this reset, your account remains secure and you may safely ignore this transmission.
                                </p>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    `;

    const transporter = await getTransporter();
    if (!transporter) {
        console.warn('[EMAIL SERVICE WARNING] Email unconfigured for password reset.');
        return { success: false, error: 'Email service unconfigured.' };
    }

    try {
        const info = await transporter.sendMail({
            from: getSenderIdentity(),
            to,
            subject: 'CodeSrijan [PASSWORD RESET REQUEST]',
            html: htmlContent
        });

        console.log('[SECURE COMMS] Password reset email accepted for %s. Message ID: %s', maskEmail(to), info.messageId);
        return { success: true, messageId: info.messageId };
    } catch (e) {
        console.error('[SECURE COMMS FAULT] Password reset send failed to %s: %s', maskEmail(to), e.message);
        return { success: false, error: e.message };
    }
};

/**
 * Dispatches account clearance confirmation
 */
export const sendWelcomeEmail = async (to, name, role = 'student') => {
    // 1. Try Google Apps Script HTTPS Relay
    if (process.env.APPS_SCRIPT_URL || customAppsScriptDispatcher) {
        const relayResult = await dispatchViaAppsScript('welcome', to, { name, role });
        if (relayResult) return relayResult;
    }

    // 2. Fall back to Gmail SMTP
    const htmlContent = `
        <table cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color: #0B0F14; padding: 40px 20px; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;">
            <tr>
                <td align="center">
                    <table cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width: 600px; background-color: #121A26; border: 2px solid #223249; border-radius: 8px; overflow: hidden;">
                        <tr>
                            <td style="background-color: #182334; border-bottom: 2px solid #223249; padding: 24px; text-align: center;">
                                <h1 style="margin: 0; color: #22C55E; font-size: 24px; font-weight: 900; letter-spacing: 3px; font-family: monospace;">CODESRIJAN</h1>
                                <p style="margin: 8px 0 0 0; color: #F4F7FB; font-size: 11px; font-family: monospace; letter-spacing: 2px;">CLEARANCE_GRANTED</p>
                            </td>
                        </tr>
                        <tr>
                            <td style="padding: 40px 32px;">
                                <h2 style="margin: 0 0 16px 0; color: #F4F7FB; font-size: 18px; font-weight: 700;">Welcome to the Platform, ${name || 'Operative'}!</h2>
                                <p style="margin: 0 0 24px 0; color: #A9B5C5; font-size: 15px; line-height: 1.6;">
                                    Your identity has been verified on the CodeSrijan network with role clearance: <strong style="color: #7C3AED; text-transform: uppercase;">${role}</strong>.
                                </p>
                                <p style="margin: 0; color: #64748B; font-size: 13px;">
                                    You can now enroll in hackathons, recruit teammates, and submit solutions directly from your workspace.
                                </p>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    `;

    const transporter = await getTransporter();
    if (!transporter) return { success: false, error: 'Email service unconfigured' };

    try {
        const info = await transporter.sendMail({
            from: getSenderIdentity(),
            to,
            subject: 'CodeSrijan [ACCOUNT ACTIVATED]',
            html: htmlContent
        });
        return { success: true, messageId: info.messageId };
    } catch (e) {
        return { success: false, error: e.message };
    }
};

/**
 * Dispatches payment rejection notice with reason and resubmission instructions
 */
export const sendPaymentRejectionEmail = async (to, { name, eventName, teamName, reason, transactionReference, feeAmount, currency = 'INR', retryUrl }) => {
    // 1. Try Google Apps Script HTTPS Relay
    if (process.env.APPS_SCRIPT_URL || customAppsScriptDispatcher) {
        const relayResult = await dispatchViaAppsScript('payment_rejected', to, {
            name,
            eventName,
            teamName,
            reason,
            transactionReference,
            feeAmount,
            currency,
            retryUrl
        });
        if (relayResult && relayResult.success) return relayResult;
    }

    // 2. Fall back to Gmail SMTP via Nodemailer
    const htmlContent = `
        <table cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color: #0B0F14; padding: 40px 20px; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;">
            <tr>
                <td align="center">
                    <table cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width: 600px; background-color: #121A26; border: 2px solid #E11D48; border-radius: 8px; overflow: hidden;">
                        <tr>
                            <td style="background-color: #881337; border-bottom: 2px solid #E11D48; padding: 24px; text-align: center;">
                                <h1 style="margin: 0; color: #FFFFFF; font-size: 24px; font-weight: 900; letter-spacing: 3px; font-family: monospace;">CODESRIJAN</h1>
                                <p style="margin: 8px 0 0 0; color: #FDA4AF; font-size: 11px; font-family: monospace; letter-spacing: 2px;">PAYMENT_AUDIT_TRANSMISSION // DECLINED</p>
                            </td>
                        </tr>
                        <tr>
                            <td style="padding: 36px 32px;">
                                <h2 style="margin: 0 0 16px 0; color: #F4F7FB; font-size: 18px; font-weight: 700;">Payment Verification Notice</h2>
                                <p style="margin: 0 0 20px 0; color: #A9B5C5; font-size: 15px; line-height: 1.6;">
                                    Hello <strong>${name || 'Operative'}</strong>,
                                </p>
                                <p style="margin: 0 0 20px 0; color: #A9B5C5; font-size: 15px; line-height: 1.6;">
                                    Your hackathon entry payment for <strong>${eventName || 'Hackathon'}</strong>${teamName ? ` (Squad: <strong>${teamName}</strong>)` : ''} has been reviewed and <strong style="color: #F43F5E;">DECLINED</strong> by the hackathon administration.
                                </p>

                                <table cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color: #1C1917; border-left: 4px solid #F43F5E; border-radius: 4px; margin: 24px 0;">
                                    <tr>
                                        <td style="padding: 20px;">
                                            <p style="margin: 0 0 6px 0; color: #F43F5E; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1.5px;">Rejection Reason</p>
                                            <p style="margin: 0 0 16px 0; color: #FFFFFF; font-size: 15px; font-weight: 600; line-height: 1.5;">${reason || 'Transaction proof or reference could not be verified against banking records.'}</p>
                                            
                                            ${transactionReference ? `
                                            <p style="margin: 0 0 4px 0; color: #A8A29E; font-size: 11px; font-weight: 700; text-transform: uppercase;">Submitted UTR / Reference:</p>
                                            <p style="margin: 0 0 12px 0; color: #E0E7FF; font-family: monospace; font-size: 13px;">${transactionReference}</p>
                                            ` : ''}

                                            ${feeAmount ? `
                                            <p style="margin: 0 0 4px 0; color: #A8A29E; font-size: 11px; font-weight: 700; text-transform: uppercase;">Fee Amount:</p>
                                            <p style="margin: 0; color: #E0E7FF; font-family: monospace; font-size: 13px;">${currency} ${feeAmount}</p>
                                            ` : ''}
                                        </td>
                                    </tr>
                                </table>

                                <p style="margin: 0 0 24px 0; color: #A9B5C5; font-size: 14px; line-height: 1.6;">
                                    <strong>How to resolve:</strong><br/>
                                    Please verify your transaction receipt, ensure the 12-digit UTR is accurately transcribed, and re-submit your proof of payment via the hackathon dashboard.
                                </p>

                                <table cellpadding="0" cellspacing="0" border="0" width="100%" style="margin: 28px 0;">
                                    <tr>
                                        <td align="center">
                                            <a href="${retryUrl || 'https://codesrijan-nine.vercel.app/payment'}" target="_blank" style="background-color: #E11D48; color: #FFFFFF; font-weight: 800; text-transform: uppercase; text-decoration: none; padding: 14px 32px; border-radius: 4px; display: inline-block; font-size: 14px; letter-spacing: 1px;">
                                                RESUBMIT PAYMENT PROOF
                                            </a>
                                        </td>
                                    </tr>
                                </table>

                                <p style="margin: 20px 0 0 0; color: #64748B; font-size: 12px; line-height: 1.5;">
                                    If you require assistance, reply to this email or contact support through the platform.
                                </p>
                            </td>
                        </tr>
                        <tr>
                            <td style="background-color: #0B0F14; border-top: 1px solid #223249; padding: 18px; text-align: center;">
                                <p style="margin: 0; color: #64748B; font-size: 11px; font-family: monospace;">CodeSrijan Automated Hackathon Protocol</p>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    `;

    const transporter = await getTransporter();
    if (!transporter) {
        console.warn('[EMAIL SERVICE WARNING] Email unconfigured for payment rejection notice.');
        return { success: false, error: 'Email service unconfigured' };
    }

    try {
        const info = await transporter.sendMail({
            from: getSenderIdentity(),
            to,
            subject: `CodeSrijan [PAYMENT REVIEW: DECLINED - ${eventName || 'Hackathon'}]`,
            html: htmlContent
        });
        console.log('[SECURE COMMS] Payment rejection email dispatched to %s. Message ID: %s', maskEmail(to), info.messageId);
        return { success: true, messageId: info.messageId };
    } catch (e) {
        console.error('[SECURE COMMS FAULT] Payment rejection send failed to %s: %s', maskEmail(to), e.message);
        return { success: false, error: e.message };
    }
};

/**
 * Dispatches payment verified confirmation email
 */
export const sendPaymentApprovalEmail = async (to, { name, eventName, teamName, transactionReference, feeAmount, currency = 'INR' }) => {
    // 1. Try Google Apps Script HTTPS Relay
    if (process.env.APPS_SCRIPT_URL || customAppsScriptDispatcher) {
        const relayResult = await dispatchViaAppsScript('payment_approved', to, {
            name,
            eventName,
            teamName,
            transactionReference,
            feeAmount,
            currency
        });
        if (relayResult && relayResult.success) return relayResult;
    }

    const htmlContent = `
        <table cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color: #0B0F14; padding: 40px 20px; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;">
            <tr>
                <td align="center">
                    <table cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width: 600px; background-color: #121A26; border: 2px solid #059669; border-radius: 8px; overflow: hidden;">
                        <tr>
                            <td style="background-color: #064E3B; border-bottom: 2px solid #059669; padding: 24px; text-align: center;">
                                <h1 style="margin: 0; color: #FFFFFF; font-size: 24px; font-weight: 900; letter-spacing: 3px; font-family: monospace;">CODESRIJAN</h1>
                                <p style="margin: 8px 0 0 0; color: #6EE7B7; font-size: 11px; font-family: monospace; letter-spacing: 2px;">PAYMENT_CLEARED // SQUAD_AUTHORIZED</p>
                            </td>
                        </tr>
                        <tr>
                            <td style="padding: 36px 32px;">
                                <h2 style="margin: 0 0 16px 0; color: #F4F7FB; font-size: 18px; font-weight: 700;">Payment Verified &amp; Squad Cleared</h2>
                                <p style="margin: 0 0 20px 0; color: #A9B5C5; font-size: 15px; line-height: 1.6;">
                                    Hello <strong>${name || 'Operative'}</strong>,
                                </p>
                                <p style="margin: 0 0 20px 0; color: #A9B5C5; font-size: 15px; line-height: 1.6;">
                                    Your payment for <strong>${eventName || 'Hackathon'}</strong>${teamName ? ` (Squad: <strong>${teamName}</strong>)` : ''} has been <strong style="color: #10B981;">VERIFIED AND CLEARED</strong> by the hackathon administration.
                                </p>
                                ${transactionReference ? `
                                <div style="background-color: #0B0F14; border: 1px solid #059669; padding: 12px 16px; border-radius: 4px; margin: 16px 0; font-family: monospace; font-size: 13px; color: #6EE7B7;">
                                    Verified UTR: <strong>${transactionReference}</strong>
                                </div>
                                ` : ''}
                                <p style="margin: 0; color: #64748B; font-size: 13px;">
                                    Your squad is now fully cleared to participate. Log into your dashboard to access the workspace, collaborate, and begin development.
                                </p>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    `;

    const transporter = await getTransporter();
    if (!transporter) return { success: false, error: 'Email service unconfigured' };

    try {
        const info = await transporter.sendMail({
            from: getSenderIdentity(),
            to,
            subject: `CodeSrijan [PAYMENT VERIFIED - ${eventName || 'Hackathon'}]`,
            html: htmlContent
        });
        return { success: true, messageId: info.messageId };
    } catch (e) {
        return { success: false, error: e.message };
    }
};

/**
 * Dispatches confirmation email to newly joined teammate
 */
export const sendTeammateJoinedEmail = async (to, teammateName, teamName, leaderName) => {
    if (!to || !to.includes('@')) return { success: false, error: 'Invalid email' };

    const htmlContent = `
        <table cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color: #0B0F14; padding: 40px 20px; font-family: monospace;">
            <tr>
                <td align="center">
                    <table cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width: 600px; background-color: #121A26; border: 2px solid #0055FF; border-radius: 8px;">
                        <tr>
                            <td style="background-color: #0055FF; padding: 20px; text-align: center;">
                                <h1 style="margin: 0; color: #FFFFFF; font-size: 22px; font-weight: 900;">CODESRIJAN SQUAD INDUCTION</h1>
                            </td>
                        </tr>
                        <tr>
                            <td style="padding: 30px; color: #F4F7FB;">
                                <p style="font-size: 16px;">Hello <strong>${teammateName || 'Operative'}</strong>,</p>
                                <p style="font-size: 14px; color: #A9B5C5;">You have officially joined squad <strong>${teamName}</strong> led by <strong>${leaderName}</strong>.</p>
                                <p style="font-size: 13px; color: #64748B;">You can now collaborate in the squad workspace, view shared problem statements, and build together.</p>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    `;

    const transporter = await getTransporter();
    if (!transporter) return { success: false, error: 'Email service unconfigured' };
    try {
        const info = await transporter.sendMail({
            from: getSenderIdentity(),
            to,
            subject: `CodeSrijan [SQUAD INDUCTION: ${teamName}]`,
            html: htmlContent
        });
        return { success: true, messageId: info.messageId };
    } catch (e) {
        return { success: false, error: e.message };
    }
};

/**
 * Dispatches notification email to squad leader when a member joins
 */
export const sendTeamLeaderNewMemberEmail = async (to, leaderName, teamName, memberName, memberEmail) => {
    if (!to || !to.includes('@')) return { success: false, error: 'Invalid email' };

    const htmlContent = `
        <table cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color: #0B0F14; padding: 40px 20px; font-family: monospace;">
            <tr>
                <td align="center">
                    <table cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width: 600px; background-color: #121A26; border: 2px solid #0055FF; border-radius: 8px;">
                        <tr>
                            <td style="background-color: #0055FF; padding: 20px; text-align: center;">
                                <h1 style="margin: 0; color: #FFFFFF; font-size: 22px; font-weight: 900;">NEW OPERATIVE INDUCTED</h1>
                            </td>
                        </tr>
                        <tr>
                            <td style="padding: 30px; color: #F4F7FB;">
                                <p style="font-size: 16px;">Squad Leader <strong>${leaderName}</strong>,</p>
                                <p style="font-size: 14px; color: #A9B5C5;"><strong>${memberName}</strong> (<span style="color: #00D4FF;">${memberEmail}</span>) has officially joined your squad <strong>${teamName}</strong>.</p>
                                <p style="font-size: 13px; color: #64748B;">Your team roster has been updated across the CodeSrijan network.</p>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    `;

    const transporter = await getTransporter();
    if (!transporter) return { success: false, error: 'Email service unconfigured' };
    try {
        const info = await transporter.sendMail({
            from: getSenderIdentity(),
            to,
            subject: `CodeSrijan [NEW OPERATIVE JOINED: ${teamName}]`,
            html: htmlContent
        });
        return { success: true, messageId: info.messageId };
    } catch (e) {
        return { success: false, error: e.message };
    }
};


export const sendRoleAssignmentEmail = async (to, name, role, assignedBy = 'CodeSrijan Administrator') => {
    const roleTitles = {
        admin: 'SYSTEM ADMINISTRATOR & COMMAND CLEARANCE',
        mentor: 'TECHNICAL MENTOR & SQUAD GUIDANCE OFFICER',
        judge: 'EVALUATION MAGISTRATE & JURY CLEARANCE',
        student: 'ACTIVE HACKER / SQUAD OPERATIVE'
    };

    const roleUrls = {
        admin: 'https://codesrijan-nine.vercel.app/admin',
        mentor: 'https://codesrijan-nine.vercel.app/mentor-command-center',
        judge: 'https://codesrijan-nine.vercel.app/judge-command-center',
        student: 'https://codesrijan-nine.vercel.app/dashboard'
    };

    const portalUrl = roleUrls[role] || 'https://codesrijan-nine.vercel.app/dashboard';
    const roleTitle = roleTitles[role] || (role ? role.toUpperCase() : 'CLEARANCE UPDATE');

    const htmlContent = `
        <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #050505; font-family: 'Space Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; padding: 40px 20px;">
            <tr>
                <td align="center">
                    <table width="100%" max-width="600" border="0" cellspacing="0" cellpadding="0" style="max-width: 600px; background-color: #0D1117; border: 4px solid #00F0FF; box-shadow: 10px 10px 0px 0px #00F0FF; padding: 0;">
                        <tr>
                            <td style="background-color: #00F0FF; padding: 25px 30px; border-bottom: 4px solid #000000;">
                                <h1 style="margin: 0; color: #000000; font-size: 26px; font-weight: 900; letter-spacing: -1px; text-transform: uppercase;">
                                    CODESRIJAN // CLEARANCE ELEVATION
                                </h1>
                                <div style="color: #000000; font-family: monospace; font-size: 13px; font-weight: 700; margin-top: 5px;">
                                    OFFICIAL ROLE PROMOTION NOTICE
                                </div>
                            </td>
                        </tr>
                        <tr>
                            <td style="padding: 35px 30px; color: #E6EDF3;">
                                <p style="font-size: 16px; line-height: 1.6; margin: 0 0 20px 0; color: #FFFFFF;">
                                    Greetings <strong style="color: #00F0FF;">${escapeHtml(name)}</strong>,
                                </p>
                                <p style="font-size: 15px; line-height: 1.6; margin: 0 0 25px 0; color: #8B949E;">
                                    Your security clearance and access level on the CodeSrijan Platform have been updated by <strong>${escapeHtml(assignedBy)}</strong>.
                                </p>
                                <div style="background-color: #161B22; border: 2px dashed #00F0FF; padding: 20px; margin-bottom: 30px; text-align: center;">
                                    <div style="font-family: monospace; font-size: 12px; color: #8B949E; text-transform: uppercase; margin-bottom: 8px;">ASSIGNED ACCESS CLEARANCE</div>
                                    <div style="font-size: 20px; font-weight: 900; color: #00F0FF; letter-spacing: 1px;">
                                        ${escapeHtml(roleTitle)}
                                    </div>
                                    <div style="margin-top: 10px; font-size: 13px; color: #58A6FF; font-family: monospace;">
                                        Role Key: [ ${escapeHtml(role ? role.toUpperCase() : '')} ]
                                    </div>
                                </div>
                                <p style="font-size: 14px; line-height: 1.6; margin: 0 0 30px 0; color: #E6EDF3;">
                                    You can now access your dedicated Command Center and execute privileged role operations across the platform.
                                </p>
                                <table width="100%" border="0" cellspacing="0" cellpadding="0">
                                    <tr>
                                        <td align="center">
                                            <a href="${portalUrl}" style="display: inline-block; background-color: #00F0FF; color: #000000; text-decoration: none; font-size: 16px; font-weight: 900; padding: 16px 36px; border: 3px solid #000000; box-shadow: 6px 6px 0px 0px #FFFFFF; text-transform: uppercase; letter-spacing: 0.5px;">
                                                ENTER COMMAND PORTAL &rarr;
                                            </a>
                                        </td>
                                    </tr>
                                </table>
                            </td>
                        </tr>
                        <tr>
                            <td style="background-color: #050505; border-top: 2px solid #30363D; padding: 20px 30px; text-align: center;">
                                <p style="margin: 0; font-family: monospace; font-size: 11px; color: #484F58;">
                                    CodeSrijan Security Framework &bull; Cryptographically Verified Operations
                                </p>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    `;

    const transporter = await getTransporter();
    if (!transporter) return { success: false, error: 'Email service unconfigured' };
    try {
        const info = await transporter.sendMail({
            from: getSenderIdentity(),
            to,
            subject: `CodeSrijan [ROLE ASSIGNMENT: ${roleTitle}]`,
            html: htmlContent
        });
        return { success: true, messageId: info.messageId };
    } catch (e) {
        console.error('[ROLE EMAIL ERROR]', e.message);
        return { success: false, error: e.message };
    }
};


export const sendHostEventNotificationEmail = async (hackathon, submittedBy = {}) => {
    const to = (
        process.env.ADMIN_NOTIFICATION_EMAIL?.trim()
        || process.env.GMAIL_USER?.trim()
        || process.env.EMAIL_USER?.trim()
        || 'codesrijan@gmail.com'
    );
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
        return { success: false, error: 'Invalid CodeSrijan notification email' };
    }

    const baseFrontend = process.env.FRONTEND_URL || 'https://codesrijan-nine.vercel.app';
    let reviewUrl = 'https://codesrijan-nine.vercel.app/admin/hackathons';
    try {
        reviewUrl = new URL('/admin/hackathons', baseFrontend).href;
    } catch {}

    const eventPayload = {
        hackathonId: hackathon?.id || '',
        name: hackathon?.name || 'Untitled Event',
        institutionName: hackathon?.institutionName || 'Not specified',
        coordinatorName: hackathon?.coordinatorName || submittedBy?.name || 'Not specified',
        coordinatorEmail: hackathon?.coordinatorEmail || submittedBy?.email || 'Not specified',
        coordinatorPhone: hackathon?.coordinatorPhone || 'Not specified',
        mode: (hackathon?.mode || 'online').toUpperCase(),
        venue: hackathon?.venue || 'Online Arena',
        entryType: hackathon?.entryType === 'paid' ? `PAID (INR ${hackathon?.fee || 0})` : 'FREE',
        registrationStart: hackathon?.registrationStart || '',
        registrationEnd: hackathon?.registrationEnd || '',
        startDate: hackathon?.startDate || '',
        endDate: hackathon?.endDate || '',
        reviewUrl
    };

    if (process.env.APPS_SCRIPT_URL || customAppsScriptDispatcher) {
        const relayResult = await dispatchViaAppsScript('host_event_proposal', to, eventPayload);
        if (relayResult?.success) return relayResult;
    }

    const htmlContent = `
        <table cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color: #0B0F14; padding: 32px 16px; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;">
            <tr>
                <td align="center">
                    <table cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width: 620px; background-color: #121A26; border: 2px solid #223249; border-radius: 8px; overflow: hidden;">
                        <tr>
                            <td style="background-color: #050505; border-bottom: 3px solid #00F0FF; padding: 20px 28px;">
                                <div style="font-family: monospace; font-size: 11px; color: #00F0FF; text-transform: uppercase; letter-spacing: 1px;">CodeSrijan &bull; Host Event Request</div>
                                <h2 style="margin: 6px 0 0 0; color: #FFFFFF; font-size: 20px;">New Hackathon Proposal: ${escapeHtml(eventPayload.name)}</h2>
                            </td>
                        </tr>
                        <tr>
                            <td style="padding: 24px 28px; color: #E6EDF3; font-size: 14px; line-height: 1.6;">
                                <p style="margin: 0 0 16px 0;">A new hackathon hosting request was submitted on CodeSrijan.</p>
                                <table cellpadding="6" cellspacing="0" border="0" width="100%" style="background-color: #0D1117; border: 1px solid #30363D; font-family: monospace; font-size: 13px; color: #E6EDF3;">
                                    <tr><td style="color: #8B949E; width: 170px;">Hackathon ID:</td><td>${escapeHtml(eventPayload.hackathonId)}</td></tr>
                                    <tr><td style="color: #8B949E;">Institution:</td><td>${escapeHtml(eventPayload.institutionName)}</td></tr>
                                    <tr><td style="color: #8B949E;">Coordinator:</td><td>${escapeHtml(eventPayload.coordinatorName)}</td></tr>
                                    <tr><td style="color: #8B949E;">Coordinator Email:</td><td>${escapeHtml(eventPayload.coordinatorEmail)}</td></tr>
                                    <tr><td style="color: #8B949E;">Coordinator Phone:</td><td>${escapeHtml(eventPayload.coordinatorPhone)}</td></tr>
                                    <tr><td style="color: #8B949E;">Mode / Venue:</td><td>${escapeHtml(eventPayload.mode)} &bull; ${escapeHtml(eventPayload.venue)}</td></tr>
                                    <tr><td style="color: #8B949E;">Entry Type:</td><td>${escapeHtml(eventPayload.entryType)}</td></tr>
                                </table>
                                <div style="margin-top: 24px; text-align: center;">
                                    <a href="${escapeHtml(reviewUrl)}" style="display: inline-block; background-color: #00F0FF; color: #000000; text-decoration: none; font-weight: 800; padding: 12px 24px; border: 2px solid #000000; text-transform: uppercase; font-size: 13px;">Review in Admin Panel &rarr;</a>
                                </div>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    `;

    let transporter = null;
    try {
        transporter = await getTransporter();
    } catch (dnsErr) {
        console.error('[HOST EVENT EMAIL ERROR]', dnsErr.message);
        return { success: false, provider: 'smtp', error: dnsErr.message };
    }
    if (!transporter) return { success: false, provider: 'none', error: 'Email service unconfigured' };
    try {
        const info = await transporter.sendMail({
            from: getSenderIdentity(),
            to,
            replyTo: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(eventPayload.coordinatorEmail) ? eventPayload.coordinatorEmail : undefined,
            subject: `CodeSrijan [HOST EVENT REQUEST]: ${eventPayload.name}`,
            html: htmlContent
        });
        console.log('[HOST EVENT EMAIL] Dispatched via SMTP to %s (messageId: %s)', maskEmail(to), info.messageId);
        return { success: true, provider: 'smtp', messageId: info.messageId };
    } catch (e) {
        console.error('[HOST EVENT EMAIL ERROR]', e.message);
        return { success: false, provider: 'smtp', error: e.message };
    }
};