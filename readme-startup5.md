# Startup 5: Streak

Streak is a CRM that lives inside Gmail. You track sales, partnerships, hiring and other pipelines right in your inbox, and it has email tools like tracking, send later and mail merge.

CRMs get stale because nobody wants to update them. Our upgrade reads email threads and suggests the update for you: the stage, the next step and its date, the contacts, the deal value, and a draft follow-up. Every field it pulls out has to point to proof in the thread, and every draft gets checked so it can't make up prices, dates or promises.

## 1. Solves one problem extremely well
Keep the pipeline accurate without anyone typing it in. We're not replacing Streak's other features and We're not building a general email assistant. It reads threads and keeps the pipeline right.

## 2. You know the target customers or have direct access to them
Small sales, partnerships and recruiting teams that live in Gmail and only half-update their pipeline.
**[FILL IN something true here, like outreach we do for a club or job, or 2-3 people running a pipeline who'd try it]**

## 3. You are familiar with (or can quickly learn) most of the required infrastructure
Python with FastAPI, the built-in `email` library for reading .eml and .mbox files, a database for pipelines and deals, a simple board page, and the Anthropic API. For test data We can write fake sales threads or use a public email dataset. Connecting to Gmail is optional.

## 4. Reimagines the problem space to make it significantly better
Today the CRM is a form you fill in after the email. We flip that so the email thread is the input and the CRM update is a suggestion with citations. The user reviews a change like "Stage: Demo -> Proposal, because they wrote 'we'd like to see pricing'" instead of doing data entry.

## 5. An LLM/generative model is core to the solution
Figuring out what a messy thread means for a deal is a language problem. Is it a soft no, a pricing request, or "let's circle back in Q2"? Writing a decent follow-up is too. Rules and keyword filters can't really do that, so the model is the center of it.

## 6. Validation Guardrail
No suggestion or draft reaches the user until it passes:
- valid JSON, the stage is one of the pipeline's real stages, and contacts are people actually in the thread
- every extracted field has an evidence quote that has to appear in the thread text (after cleaning up spacing and case), otherwise the field is rejected
- relative dates like "next Tuesday" get resolved by code using the email's send date, not by the model, and any amount has to appear in the thread
- drafts can't include numbers, dates, prices or attachment mentions that aren't in the thread or the CRM record, and they have to go to the right recipient and stay within length and tone limits

## 7. Self-Correction Loop
Errors come back with specifics, like "deal_value: quote '$40k' not found in thread" or "draft mentions 'Thursday at 3pm', which isn't in the thread". The model gets its last output plus the errors and has to fix them, either by finding a real quote, marking the field unknown, or removing the claim. Up to 3 tries. Fields that still fail are left blank and flagged for the user, not guessed.

## 8. Deployability
A FastAPI web app where users upload .eml or .mbox files or paste a thread, with a board view of the pipeline, hosted on Render or Fly.io. Connecting straight to Gmail is a stretch goal, since Gmail's read permissions are "restricted" and public use needs Google's review. We'd run it in Google's testing mode for a few users and keep file upload as the main path. Either way We can deploy it ourselves.