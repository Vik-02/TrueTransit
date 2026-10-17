# Startup 4: Napkin Math

Napkin Math is an AI food journal. It tries to make logging fun with photos and game-like stuff, and it tailors advice to your goals, like marathon training or figuring out what's bothering your stomach.

AI nutrition apps sound personal, but their insights are often just guesses and their food estimates can be way off. Our upgrade does two things. First, every meal the LLM logs from a photo or description gets checked against real nutrition data before it's saved. Second, every insight (like "dairy seems to line up with your stomach trouble") has to come with evidence that our code recomputes from the user's own log. If the data doesn't back it up, the insight doesn't show up. Instead of manually logging things, we'll have an AI model automatically detect food types and amounts from images, reccomend meal plans, etc.

## 1. Solves one problem extremely well
Help someone figure out what in their eating is affecting how they feel, using a log they can trust. No meal plans, no calorie-deficit coaching, no social features. Just accurate logging and answers backed by evidence when you ask what's going on.

## 2. You know the target customers or have direct access to them
People who track food for a reason besides weight loss, like athletes fueling training, people with digestive problems, or anyone who wants to spot patterns. We know individuals who track their food for athletic training.

## 3. You are familiar with (or can quickly learn) most of the required infrastructure
Python with FastAPI, SQLite or Postgres for meals and symptom check-ins, the USDA FoodData Central API (it's free) for reference nutrition, an LLM that takes photos, and a simple web page. We can upload photos from our computers to build and test it.

## 4. Reimagines the problem space to make it significantly better
Most trackers just trust what the LLM says. We treat its answer as a proposal that has to hold up against reference data and the user's history. That moves it from a confident coach to something more like a careful analyst who shows their work.

## 5. An LLM/generative model is core to the solution
The model figures out the foods and portions from photos and loose text like "had about half a burrito bowl", then writes the pattern insights in plain language. A database lookup can't do either one, and the photo part needs vision.

## 6. Validation Guardrail
Nothing is saved or shown until it passes these:
- meals: valid schema, each item matched to a USDA entry, portion weights in a believable range, calories roughly consistent with the macros (about 4/4/9 per gram of protein/carb/fat), and a sane total for the meal
- insights: each claim has to include evidence (food, symptom, time window) that code recomputes from the database. It needs a minimum number of times the two happened together and has to beat the user's normal rate, or it gets rejected
- safety: no diagnoses or medical claims, no extreme calorie or restriction targets, and if the user shows signs of disordered eating the app shows a supportive message pointing to professional help and stops giving tracking advice

## 7. Self-Correction Loop
Failures come back as specific errors like "rice: 900 g is outside the believable range for one serving (50 to 500 g)", "720 calories but the macros add up to 480", or "dairy -> bloating has 1 co-occurrence, minimum is 3". The model gets its last output and the errors and has to fix it, either by re-estimating the meal, softening the claim to "not enough data yet", or dropping it. Up to 3 tries, and if it still fails the entry is marked for the user to confirm by hand instead of saved as fact.

## 8. Deployability
A FastAPI service with a simple web page on Render or Fly.io, with either a managed Postgres or a SQLite volume. The USDA API and the model API are just HTTPS calls with keys in environment variables, and nothing needs special hardware. We can deploy it ourselves.
