import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

// Sends the OTP SMS. Pick the provider with SMS_PROVIDER:
//   console (default outside production) — logs the code; for local dev
//   screen  — no SMS is sent; the code is returned to the app and shown
//             on screen. Interim mode until an SMS provider is set up:
//             it proves nothing about owning the phone number.
//   twilio  — TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and either
//             TWILIO_MESSAGING_SERVICE_SID or TWILIO_FROM
// Production refuses to start an OTP flow on the console provider.
export interface SmsSender {
  send(toE164: string, text: string): Promise<void>;
}

@Injectable()
export class SmsService implements SmsSender {
  private readonly logger = new Logger('SMS');

  constructor() {
    if (this.isOnScreen) {
      this.logger.warn('SMS_PROVIDER=screen: sign-in codes are shown in the app, not texted. Phone numbers are NOT verified.');
    }
  }

  get provider(): string {
    return (process.env.SMS_PROVIDER ?? 'console').trim().toLowerCase();
  }

  /** True when the code is handed back to the app instead of texted. */
  get isOnScreen(): boolean {
    return this.provider === 'screen';
  }

  /** True when codes are only printed to the server log (local dev). */
  get isConsole(): boolean {
    return this.provider === 'console';
  }

  async send(toE164: string, text: string): Promise<void> {
    if (this.isOnScreen) return;
    if (this.isConsole) {
      if (process.env.NODE_ENV === 'production') {
        throw new ServiceUnavailableException('SMS is not configured.');
      }
      this.logger.log(`[dev SMS to ${toE164}] ${text}`);
      return;
    }
    if (this.provider === 'twilio') {
      return this.sendTwilio(toE164, text);
    }
    throw new ServiceUnavailableException(`Unknown SMS_PROVIDER "${this.provider}".`);
  }

  private async sendTwilio(to: string, body: string): Promise<void> {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const service = process.env.TWILIO_MESSAGING_SERVICE_SID;
    const from = process.env.TWILIO_FROM;
    if (!sid || !token || (!service && !from)) {
      throw new ServiceUnavailableException('SMS is not configured.');
    }
    const form = new URLSearchParams({ To: to, Body: body });
    if (service) form.set('MessagingServiceSid', service);
    else form.set('From', from!);
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      this.logger.error(`Twilio send failed: ${response.status} ${await response.text()}`);
      throw new ServiceUnavailableException('Could not send the SMS. Please try again.');
    }
  }
}
