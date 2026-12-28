# Product requirements

**Status:** draft, awaiting the project owner's approval.

**Goal:** a non-technical business owner can write an announcement, personalize it with each customer's name and send it safely to the right customers, at no cost.

Each requirement is marked `must` (version 1) or `later`. Unknowns are in [open-questions.md](open-questions.md).

## Access

### REQ-001 (must): Sign in with Google
Only Google accounts on an approved list can open the admin panel or read any data.

## Customers

### REQ-002 (must): Import customers from a CSV file
The owner sees a preview and an error report before anything is saved. Importing the same file again creates no duplicates and never resubscribes anyone.

### REQ-003 (must): Resolve duplicate addresses
Each email address belongs to one customer. When the names differ, the owner chooses a name or a neutral greeting.

### REQ-004 (must): Manage customers
The owner can search, add, edit and delete customers.

### REQ-006 (must): Manage groups
The owner can create, rename and delete groups, such as "Loyal customers". A customer can be in several groups. Many customers can be added or removed at once. Deleting a group does not delete its customers.

### REQ-028 (must): Erase a deleted customer
Deleting a customer also removes her name and address from campaign records. The totals stay correct, and an earlier unsubscribe still counts.

## Templates

### REQ-007 (must): Manage email templates
The owner can create, edit, copy and delete several templates. She can also create one while she makes a campaign. Changing a template does not change a campaign that has already been confirmed.

### REQ-008 (must): Personalize with the customer's name
Templates can contain `{{firstName}}`, `{{lastName}}` and `{{fullName}}`, each with a fallback for missing names.

### REQ-009 (must): Preview and test
The owner can preview an email as a real customer would see it, and send a test only to herself.

### REQ-010 (must): Starter templates
Four examples are included: announcement, promotion, new product and loyalty thank-you.

### REQ-027 (must): Pictures in emails
The owner can add pictures to a template. Customers see them inside the email, without paid storage or a public web address.

## Campaigns

### REQ-011 (must): Choose recipients
The owner can send to everyone, one or more groups, or selected customers. A group can also be excluded. Each address receives at most one email per campaign.

### REQ-012 (must): Review before sending
Before confirming, the owner sees the template, final count, skipped customers with reasons, and the expected finish date.

### REQ-013 (must): Send from the cloud
Sending continues when the owner's computer is off. It goes through the chosen Gmail account (REQ-026), respects a daily limit and continues the next day.

### REQ-026 (must): Choose the sending account
The owner chooses in the admin panel which connected Gmail account sends. Each account is connected once by hand. Exactly one account sends at a time, and no Gmail password or token is stored in the app.

### REQ-014 (must): Never send twice
A crash, retry or overlapping run does not send the same campaign twice to one address. If the result of a send is uncertain, it is reported and not repeated automatically.

### REQ-015 (must): Control and follow a campaign
The owner can pause, resume and cancel. She sees how many emails are sent, failed, uncertain and remaining, from any device.

### REQ-016 (must): Unsubscribe
Every campaign email has a working unsubscribe link that needs no sign-in. It takes effect before the next email is sent. An unsubscribe cannot be undone in the app.

### REQ-017 (must): Sender details
Every campaign email shows the business name, mailing address and contact details.

### REQ-018 (must): Mark bad addresses
The owner can mark an address as bounced, which stops future sends to it.

## Records

### REQ-019 (must): Send history
The owner can see which campaigns were sent, when, by whom and to how many customers.

### REQ-020 (must): Download a backup
The owner can download all data and restore it from that file.

## Quality

### REQ-021 (must): No running cost
The product runs within free plans that need no payment card. Reaching a limit pauses the service instead of creating a charge.

### REQ-022 (must): Privacy
Customer details never appear in the code repository, logs or test data. Visitors who are not signed in cannot read any customer data.

### REQ-023 (must): Easy to use
Screens use plain language and work on a phone.

## Later

### REQ-024 (later): Schedule a campaign
The owner can choose a future start date.

### REQ-025 (later): Detect bounces automatically
Bounced addresses are found without manual work.

## Not planned
SMS, automated email sequences and online store features.

REQ-005 (consent) was removed by the project owner on 2026-12-28. Its number is not used again.

## What is known about the customer list
Totals only, from the first review of the file:

| Finding | Count |
|---|---|
| Records | 1,496 |
| Unique email addresses | 1,413 |
| Addresses used more than once | 81 |
| Of those, with different first names | 38 |
| Records without an email address | 2 |
| Records with a last name | 712 |
| Records with an email marked "Never subscribed" | 1,494 |
