# free-food-sf

A browser agent that scrapes [Luma SF](https://lu.ma/sf) and [Eventbrite](https://www.eventbrite.com/d/ca--san-francisco/food-drink/) for upcoming San Francisco events, then ranks them by likelihood of free food and drinks.

Built with [Stagehand](https://github.com/browserbase/stagehand) and [Browserbase](https://www.browserbase.com/).

## How it works

1. Navigates to Luma SF and extracts all visible events in one pass
2. For high-likelihood events (≥50%), clicks through to each event page for detailed extraction
3. Scrapes the top Eventbrite food & drink listings individually
4. Scores every event 0–100 based on how likely attendees are to get free food or drinks
5. Prints results ranked by score

**Scoring guide:**
- **90–100** — explicitly mentions free food, drinks, snacks, wine, pizza, etc.
- **70–89** — tech/startup event, product launch, demo night, hackathon
- **50–69** — networking, mixer, happy hour, after-party
- **30–49** — community event, panel, workshop
- **0–29** — job fair, concert, lecture, yoga class (no food expected)

## Setup

1. Copy `.env.example` to `.env` and fill in your API keys:

```bash
cp .env.example .env
```

Required keys:
- `BROWSERBASE_API_KEY` — from [Browserbase](https://www.browserbase.com/)
- `BROWSERBASE_PROJECT_ID` — your Browserbase project ID
- `ANTHROPIC_API_KEY` — used by Stagehand for AI extraction

2. Install dependencies:

```bash
npm install
```

## Usage

```bash
npm start
```

Output example:
```
🍕 SF FREE FOOD EVENTS — RANKED BY LIKELIHOOD:

1. [ 95%] OpenAI Demo Night
        🕐 Thursday Apr 24 · 6:00 PM · South Park, SF
        🍽️  Free food and drinks provided
        💭 Product launch events at this venue always include catered food and an open bar.
        🔗 https://lu.ma/...
```
