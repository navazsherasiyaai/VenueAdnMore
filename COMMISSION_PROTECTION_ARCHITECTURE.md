# VenuePartner Communication and Booking Protection Architecture

## Business Rule

Venue partners never receive client email or phone values until a proposal is accepted and a booking is confirmed. Until then, all messages, files, proposals, status changes, and client actions happen through VenuePartner and are audit logged.

## Core Collections

- `Inquiry`: source record for the event request, public token, lifecycle status, accepted proposal, booking confirmation timestamp, first response timestamp, and contact reveal log.
- `Message`: WhatsApp-style thread items linked to an inquiry. Sender types are `client`, `partner`, `admin`, and `system`.
- `Attachment`: file metadata for message/proposal uploads. Storage can be S3 through the existing upload utility.
- `Proposal`: proposal builder/upload output linked to an inquiry, with sent/opened/viewed/accepted/rejected timestamps.
- `Booking`: created only after proposal acceptance. Carries commission eligibility, rate, amount, and currency.
- `AuditLog`: immutable event trail for inquiry creation, message send, proposal actions, status changes, and contact reveal.
- `Notification`: dashboard/email notification records for admin and venue partners.

## API Surface

- `POST /api/inquiries`: creates inquiry, generates `inquiryCode` and `publicToken`, emails secure client link, notifies partner with masked data.
- `GET /api/inquiries`: partner/admin inquiry list. Partners receive masked contact data unless booked.
- `GET /api/communications/threads/:id`: protected partner/admin inquiry detail with messages, proposals, bookings, and audit for admins.
- `POST /api/communications/threads/:id/messages`: partner/admin sends platform message; client receives secure-link email notification.
- `POST /api/communications/threads/:id/proposals`: partner sends proposal, links it to inquiry, marks status `Negotiation`.
- `POST /api/communications/threads/:id/reveal-contact`: returns contact fields only after booking confirmation and logs reveal.
- `GET /api/communications/public/:token`: no-login client portal.
- `POST /api/communications/public/:token/messages`: client replies inside platform.
- `POST /api/communications/public/:token/proposals/:proposalId/view`: tracks proposal views.
- `POST /api/communications/public/:token/proposals/:proposalId/respond`: accepts/rejects proposal; acceptance creates booking and enables contact reveal.
- `GET /api/admin/analytics/protection`: response rate, proposal rate, booking rate, average response time, commission earned.

## Status Lifecycle

`New Inquiry -> Replied -> Negotiation -> Proposal Accepted -> Booked -> Event Completed`

Current implementation stores accepted proposals directly as `Booked` because booking confirmation is created in the same transaction-like workflow. `Proposal Accepted` can be used as an intermediate state later if payment/deposit collection is added.

## Automation

- Partner first message: status becomes `Replied`.
- Proposal sent: status becomes `Negotiation`.
- No client response for 48 hours after partner message: status becomes `Follow-up Needed`.
- Proposal accepted: booking created, status becomes `Booked`, commission eligibility recorded, contact reveal becomes allowed.

## Real-Time Events

Socket.IO rooms use `inquiry:{inquiryId}`.

- `message:new`
- `proposal:sent`
- `proposal:accepted`
- `proposal:rejected`

## UI Screens

- Partner opportunities list: filters by inquiry status and always masks contact until booked.
- Partner inquiry detail: inquiry summary, message thread, proposal sender/history, booking-gated reveal.
- Client public portal: secure no-login token page with messages, proposal download/action controls.
- Admin dashboard additions: protection analytics and full inquiry/thread/audit visibility.

## Production Hardening Checklist

- Encrypt `Inquiry.email` and `Inquiry.phone` at rest or move them to a separate encrypted contact vault.
- Replace placeholder attachment metadata with signed S3 uploads/downloads.
- Add idempotency to proposal acceptance so duplicate clicks cannot create duplicate bookings.
- Add stricter token rotation and optional one-time email OTP for sensitive proposal acceptance.
- Add tests for masking, reveal gating, proposal acceptance, and admin analytics.
