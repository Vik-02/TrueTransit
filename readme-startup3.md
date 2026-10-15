# Startup 3: MagicBus

MagicBus sells software to transit agencies and employers that run vanpools. It tracks open seats live, lets people book them in an app, and helps people start new vanpools.

Our upgrade is about how hard it is to actually set one up. Everyone's commute is a little weird, like "We start at 8 but leave early on Fridays and can't be at Pine St before 7:15." In our version people just type that in plain English. The LLM turns the notes into constraints and proposes real vanpools, with who rides, where the stops are and what time each pickup is. Code checks every proposal against the hard limits before anyone sees it.

## 1. Solves one problem extremely well
Given an employer's commuters and their messy notes, make vanpool groups that would actually work. We're not doing payments, van leasing or driver management. It's only who rides together, where and when.

## 2. You know the target customers or have direct access to them
Employers and transit programs that want to start vanpools, and the commuters who'd join. Many clubs on grounds have vanpool systems where people volunteer to drive club members to certain events; hectic and confusing group chat communication could be replaced with this software.

## 3. You are familiar with (or can quickly learn) most of the required infrastructure
Python, FastAPI, SQLite or Postgres, a distance function (haversine with a fudge factor for roads, or a free routing API if We want), and the Anthropic API. For testing We'd make up fake commuters around a worksite, so We don't need any real data.

## 4. Reimagines the problem space to make it significantly better
Instead of rigid forms where you hope enough people line up, it starts from what people say and does the matching for them. It gives back pools that are ready to join, with stops and times. It also explains each one (how much detour, when you'd arrive), which should make it easier for people to say yes.

## 5. An LLM/generative model is core to the solution
A form can't do three things the model does here. It understands the free-text notes and turns them into constraints. It proposes groupings and stop orders and weighs tradeoffs, like splitting one group into two versus making a longer detour. And it writes the explanation each rider sees. Take the model out and you're back to dropdowns.

## 6. Validation Guardrail
Code checks every proposal before it's shown:
- valid JSON, every rider ID exists, and nobody is in more than one pool
- pool size fits the van's seats
- each pickup stop is within a max distance of the rider's home, and the detour per rider is under a limit
- estimated arrival at work is inside each rider's window, and total route time is under a cap
- any numbers in the rider-facing text (minutes, miles, times) match what the code computed

## 7. Self-Correction Loop
Each violation becomes a specific error like "pool 2: rider R14 detour is 22 min, limit is 15" or "pool 1: arrival 8:12 is after rider R07's latest time of 8:00". Those go back to the model along with its last proposal, and it only revises the broken pools. Up to 3 rounds. A pool that still fails gets dropped and its riders show up as unmatched, so nobody gets handed a bad match.

## 8. Deployability
A FastAPI app with a basic web page for commuter input and a results page, hosted on Render or Fly.io. The demo runs on fake data so there's no hardware or fleet system to hook up. The API key is an environment variable. We can deploy all of it ourselves.
