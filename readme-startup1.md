# Startup 1: Slidely AI
Slidely makes slides inside PowerPoint and learns a company's colors, fonts and layouts from their old decks so new slides match.

Our upgrade is about trust. AI decks usually look fine, but sometimes a number is wrong or the text spills out of its box. In our version you give it a brief, a CSV and a brand template. The LLM doesn't write the slides directly. It fills out a JSON spec for each slide, and any number on a slide is a pointer to a cell in the CSV instead of text the model types. A checker looks at every slide, and only the ones that pass get built into a real .pptx.

## 1. Solves one problem extremely well
The one problem is getting from a brief and a spreadsheet to a deck that matches the brand and has numbers you can trace back to the data. We're not building a design tool or an editor or an image generator. If you can present the deck without rechecking every number, it worked.

## 2. You know the target customers or have direct access to them
The people We're aiming at are analysts, students running finance or club decks, and small teams that make the same data-heavy deck every month or quarter and get bitten by copy-paste mistakes. We could test this project with our classmates and fellow club members who create and use slides on a regular basis.

## 3. You are familiar with (or can quickly learn) most of the required infrastructure
It's mostly Python. We'd use python-pptx to read the template and write the file (a .pptx is just zipped XML), Pydantic for the slide spec, pandas for the CSV, Pillow to measure text, FastAPI for the backend, and the Anthropic API for the model. None of it needs special hardware and We can learn the parts We don't know yet pretty quickly.

## 4. Reimagines the problem space to make it significantly better
Most tools generate a slide and hope it's right. Here the model fills in a form and code decides if it's acceptable. Since numbers are references like `revenue[2025]` that our code looks up, the model can't invent a figure. It can still pick the wrong one, so the checker also recomputes any number mentioned in a title and compares it to the data.

## 5. An LLM/generative model is core to the solution
The model does the parts that need judgment. It reads the brief, decides what the story is and what order the slides go in, picks which data to show and in which layout, and writes titles that actually say something about the data. Without it there's no deck, so it isn't a chatbot on the side.

## 6. Validation Guardrail
Nothing gets rendered or shown until it passes the validator, which is all normal code:
- the JSON matches the schema and the layout exists in the template
- only fonts and theme colors from the template, and text contrast is good enough (WCAG AA)
- text fits the placeholder, using font metrics, and titles/bullets stay under the length limit for that layout
- every data reference points to a real column and row, and numbers in titles match the data when recomputed
- no overlapping shapes, required placeholders are filled, slide count is in range

## 7. Self-Correction Loop
When a check fails, the validator writes a specific error, like "slide 3: title is 94 chars, max is 70 for title+chart" or "slide 5: column Q5 doesn't exist, available are Q1 to Q4". Those errors go back to the model with its failed output and it's told to fix just those slides. It gets up to 3 tries per slide. If a slide still fails We show the failure to the user and don't quietly ship something broken.

## 8. Deployability
It's a normal web app, a FastAPI backend with an upload form for the brief, CSV and template. We'd put it on Render or Fly.io or Railway. Nothing is stored between requests, the API key goes in an environment variable, and python-pptx is pure Python. We can deploy the whole thing ourselves.
