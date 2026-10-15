# Startup 2: Matterport

Matterport scans real spaces with its camera and turns them into 3D tours you can walk through in a browser. It's used a lot in real estate, hotels and construction.

Quick honesty note: the core of Matterport is the capture camera, and We can't build or improve hardware from our laptops. So our upgrade is for what happens after a tour exists. We're calling it TourWriter. It takes a property's room data (rooms, sizes, features) and a few photos, and writes the listing description and the captions for each room. Every claim in the text has to match the data or be visible in a photo, and it also gets checked for fair housing problems before anyone sees it.

## 1. Solves one problem extremely well
The problem is writing listing copy and tour labels that are accurate and don't get the agent in trouble, without the agent having to proofread every line. It doesn't do scanning, 3D, or marketing. Just the text.

## 2. You know the target customers or have direct access to them
Real estate agents and property managers who already have 3D tours and still write the listings by hand. We know individuals looking to find people to sublet their house or apartment that could use this to easily showcase their place to others.

## 3. You are familiar with (or can quickly learn) most of the required infrastructure
A Python backend (FastAPI), a JSON schema for the property facts, an LLM that can take photos as input, and a simple upload page. It all runs on a normal computer. For test data We'd use a few public listing photos and type in the room details ourselves.

## 4. Reimagines the problem space to make it significantly better
Right now the tour shows the space but the words around it are typed by hand and nobody checks them. A wrong square footage or a bad phrase can cause real trouble. We make the property data the source of truth, so the text gets generated from it and checked against it, and it can't wander off from the actual property.

## 5. An LLM/generative model is core to the solution
The model writes the text and looks at the photos. It describes what's in each room, picks what to highlight, and keeps the tone consistent across the description and captions. That's generation from photos plus data, so it's not a chat box added on.

## 6. Validation Guardrail
Text only reaches the user after it passes these:
- schema check: required sections are there, length limits are met, JSON is valid
- fact check in code: bedrooms, baths, square feet, year built and price have to match the data exactly, and any room or feature named has to exist in the data
- fair housing check in code: a blocklist and some patterns for steering language (family status, religion, age, disability, "safe neighborhood" and similar)
- photo check: a separate vision pass answers yes or no for each claim, like "is a granite countertop visible here?" This one is model-based so it's more of a second opinion than a hard rule. Claims that fail get removed or flagged.

## 7. Self-Correction Loop
Failures turn into specific errors like "says 3 bedrooms, data says 2" or "'perfect for young families' breaks the fair housing rule". The errors go back to the model with the draft, and it rewrites only the bad sentences. Up to 3 tries. If it still fails, the user sees the draft with the problem sentences highlighted instead of something marked as approved.

## 8. Deployability
One FastAPI service with a simple front end on Render or Fly.io. Photos are processed when uploaded, the API key lives in an environment variable, and nothing needs special hardware. We can deploy it ourselves.
