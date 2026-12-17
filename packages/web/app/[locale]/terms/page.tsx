'use client';

import Link from 'next/link';
import { CompanyIdentityBlock } from '@/components/site/CompanyIdentityBlock';

export default function TermsOfServicePage() {
  return (
    <div className="legal-page min-h-screen bg-[hsl(var(--recete-cream))] py-12 px-4">
      <div className="max-w-4xl mx-auto">
        <div className="bg-white rounded-lg shadow-sm p-8">
          <h1 className="text-3xl font-bold text-zinc-900 mb-8">Terms of Service</h1>
          <p className="text-sm text-zinc-600 mb-8">Last updated: December 17, 2026</p>

          <div className="prose prose-zinc max-w-none">
            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">1. Agreement to Terms</h2>
              <p className="text-zinc-700 mb-4">
                By accessing or using Recete (&ldquo;Service&rdquo;), provided by Recete Ltd., you
                agree to be bound by these Terms of Service. If you disagree with any part of these
                terms, you may not access the Service.
              </p>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">
                2. Description of Service
              </h2>
              <p className="text-zinc-700 mb-4">
                Recete is a white-label SaaS platform that provides post-purchase AI assistance via
                WhatsApp. The Service includes:
              </p>
              <ul className="list-disc pl-6 text-zinc-700 mb-4">
                <li>AI-powered customer support via WhatsApp</li>
                <li>Automated message scheduling and check-ins</li>
                <li>Product knowledge base management</li>
                <li>Analytics and reporting</li>
                <li>Integration with e-commerce platforms</li>
              </ul>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">3. User Accounts</h2>
              <p className="text-zinc-700 mb-4">You are responsible for:</p>
              <ul className="list-disc pl-6 text-zinc-700 mb-4">
                <li>Maintaining the confidentiality of your account credentials</li>
                <li>All activities that occur under your account</li>
                <li>Using strong passwords and protecting access to your staff accounts</li>
                <li>Your use of WhatsApp through the Service, as described in section 3a</li>
                <li>Obtaining necessary consents from end users</li>
              </ul>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">3a. WhatsApp Messaging</h2>
              <p className="text-zinc-700 mb-4">
                The Service does not use the WhatsApp Business API. Messages are sent from your own
                WhatsApp number, which you link to the Service as a device (in the same way as
                WhatsApp Web). You can unlink it at any time from WhatsApp or from your dashboard.
              </p>
              <p className="text-zinc-700 mb-4">You are responsible for:</p>
              <ul className="list-disc pl-6 text-zinc-700 mb-4">
                <li>
                  Holding a WhatsApp account for that number and complying with WhatsApp&apos;s
                  terms and policies that apply to it
                </li>
                <li>
                  Obtaining and recording your customers&apos; consent before they are sent
                  messages, honouring opt-outs (such as a reply of STOP), and complying with the
                  marketing and data-protection laws that apply to you
                </li>
                <li>
                  The content and volume of the messages sent from your number
                </li>
              </ul>
              <p className="text-zinc-700 mb-4">
                WhatsApp may limit, suspend or ban numbers that send automated or unsolicited
                messages, or that customers block or report. That risk rests with you as the owner
                of the number. Recete does not control WhatsApp&apos;s enforcement decisions and is
                not liable for any restriction WhatsApp places on your number. Guidance is
                available on our{' '}
                <Link href="/whatsapp-gdpr" className="text-blue-600 hover:underline">
                  WhatsApp &amp; GDPR page
                </Link>
                .
              </p>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">
                4. Data Protection Addendum
              </h2>
              <p className="text-zinc-700 mb-4">
                If you use the Service to process customer personal data, our Data Processing
                Addendum applies and is incorporated into these Terms. Recete acts as a processor
                for merchant customer data handled on the merchant’s behalf.
              </p>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">5. Acceptable Use</h2>
              <p className="text-zinc-700 mb-4">You agree not to:</p>
              <ul className="list-disc pl-6 text-zinc-700 mb-4">
                <li>Use the Service for illegal or unauthorized purposes</li>
                <li>Send spam, unsolicited messages, or violate anti-spam laws</li>
                <li>Impersonate others or provide false information</li>
                <li>Interfere with or disrupt the Service</li>
                <li>Attempt to gain unauthorized access to the Service</li>
                <li>Use the Service to violate any third-party rights</li>
              </ul>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">6. Payment and Billing</h2>
              <p className="text-zinc-700 mb-4">
                Subscription fees are billed in advance. You agree to pay all fees associated with
                your subscription plan. We reserve the right to change pricing with 30 days notice.
              </p>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">
                7. Intellectual Property
              </h2>
              <p className="text-zinc-700 mb-4">
                The Service and its original content are owned by Recete and protected by
                international copyright laws. You retain ownership of your data and content.
              </p>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">
                8. Limitation of Liability
              </h2>
              <p className="text-zinc-700 mb-4">
                To the maximum extent permitted by law, Recete shall not be liable for any indirect,
                incidental, special, or consequential damages arising from your use of the Service.
              </p>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">9. Termination</h2>
              <p className="text-zinc-700 mb-4">
                We may terminate or suspend your account immediately, without prior notice, for
                conduct that we believe violates these Terms or is harmful to other users, us, or
                third parties.
              </p>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">
                10. Security and Incident Handling
              </h2>
              <p className="text-zinc-700 mb-4">
                We maintain internal security and incident-response procedures to detect, contain,
                investigate, and remediate security incidents. Where required, we will notify
                affected merchants without undue delay after confirming a personal data incident.
              </p>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">11. Changes to Terms</h2>
              <p className="text-zinc-700 mb-4">
                We reserve the right to modify these Terms at any time. We will notify you of any
                material changes via email or through the Service. Your continued use constitutes
                acceptance of the modified Terms.
              </p>
            </section>

            <section className="mb-8">
              <h2 className="text-2xl font-semibold text-zinc-900 mb-4">12. Contact Information</h2>
              <p className="text-zinc-700 mb-4">
                For questions about these Terms, please contact us at{' '}
                <a href="mailto:legal@recete.co.uk" className="text-blue-600 hover:underline">
                  legal@recete.co.uk
                </a>
              </p>
              <ul className="list-none text-zinc-700 mb-4">
                <li>RECETE LTD</li>
                <li>Registered office: 71-75 Shelton Street, Covent Garden, London, WC2H 9JQ</li>
                <li>Company number: 17082027</li>
                <li>Phone: +44 7915 922506</li>
              </ul>
            </section>
          </div>

          <div className="mt-8">
            <CompanyIdentityBlock compact />
          </div>

          <div className="mt-8 pt-8 border-t border-zinc-200">
            <Link href="/" className="text-blue-600 hover:text-blue-700 font-medium">
              ← Back to Home
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
