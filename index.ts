import { defineFn } from "@browserbasehq/sdk-functions";
import { Stagehand } from "@browserbasehq/stagehand";
import { Resend } from "resend";
import { z } from "zod/v3";

type Params = {
  recipient?: string;       // override RESEND_TO_EMAIL env var
  threshold?: number;       // min likelihood %, default 80
  apiKey?: string;          // Browserbase API key (use when env var not set)
  anthropicApiKey?: string; // Anthropic API key (use when env var not set)
  resendApiKey?: string;    // Resend API key (use when env var not set)
};

type ScoredEvent = {
  name: string;
  timeAndLocation: string;
  likelihood: number;
  reasoning: string;
  foodAndDrinks: string;
  url: string;
};

const scoredListingSchema = z.object({
  events: z.array(
    z.object({
      name: z.string(),
      time: z.string(),
      likelihood: z.number().min(0).max(100),
      reasoning: z.string(),
      foodAndDrinks: z.string(),
    }),
  ),
});

const detailSchema = z.object({
  name: z.string(),
  timeAndLocation: z.string(),
  likelihood: z.number().min(0).max(100),
  reasoning: z.string(),
  foodAndDrinks: z.string(),
});

const LISTING_PROMPT = `Extract all event cards from this page. For each, score the likelihood (0-100) that attendees will get free food or drinks:

90-100 → explicitly mentions free food, drinks, pho, pizza, wine, snacks, etc.
70-89  → tech/startup event, product launch, demo night, hackathon (almost always have food)
50-69  → networking event, professional meetup, mixer, happy hour, after-party
30-49  → community event, panel, workshop (sometimes have light refreshments)
10-29  → general event where food is possible but not typical
0-9    → job fair, concert, yoga class, film screening, lecture (no food expected)

For each event return: name, time, likelihood (int), reasoning (1 sentence), foodAndDrinks (what's offered or expected, empty string if nothing).`;

const DETAIL_PROMPT = `Analyze this event page and estimate the likelihood (0-100) that attendees get free food or drinks.

90-100 → explicitly offers free food/drinks to attendees
70-89  → tech/startup/product launch (almost always have food)
50-69  → networking, mixer, happy hour
30-49  → community/workshop events
0-29   → performances, job fairs, lectures (no food expected)

Extract: name, timeAndLocation (date + time + venue), likelihood (int), reasoning (1 sentence), foodAndDrinks (what's offered or empty string).`;

defineFn("free-food-sf", async (ctx, rawParams) => {
  const params = (rawParams ?? {}) as Params;
  const recipient = params.recipient ?? process.env["RESEND_TO_EMAIL"] ?? "";
  const threshold = params.threshold ?? 80;
  const bbApiKey = params.apiKey ?? process.env["BROWSERBASE_API_KEY"];
  const anthropicApiKey = params.anthropicApiKey ?? process.env["ANTHROPIC_API_KEY"];
  const resendApiKey = params.resendApiKey ?? process.env["RESEND_API_KEY"];

  console.log(`Starting free-food-sf, session: ${ctx.session.id}, threshold: ${threshold}%`);

  const stagehand = new Stagehand({
    env: "BROWSERBASE",
    browserbaseSessionID: ctx.session.id,
    apiKey: bbApiKey,
    model: {
      modelName: "anthropic/claude-sonnet-4-6",
      apiKey: anthropicApiKey,
    },
    verbose: 1,
  });

  await stagehand.init();
  const page = stagehand.context.pages()[0]!;

  const results: ScoredEvent[] = [];

  try {
    // ---- Luma SF ----
    const LUMA_URL = "https://lu.ma/sf";
    await page.goto(LUMA_URL);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(3000);

    const lumaListing = await stagehand.extract(LISTING_PROMPT, scoredListingSchema);

    for (const event of lumaListing.events) {
      if (event.likelihood < 30) continue;

      if (event.likelihood >= 50) {
        try {
          await stagehand.act(`click the "${event.name}" event`);
          await page.waitForTimeout(2500);
          const url = page.url();

          const detail = await stagehand.extract(DETAIL_PROMPT, detailSchema);
          results.push({ ...detail, url });

          await page.goto(LUMA_URL);
          await page.waitForLoadState("networkidle");
          await page.waitForTimeout(1500);
          continue;
        } catch { /* fall through to listing data */ }
      }

      results.push({
        name: event.name,
        timeAndLocation: event.time,
        likelihood: event.likelihood,
        reasoning: event.reasoning,
        foodAndDrinks: event.foodAndDrinks,
        url: LUMA_URL,
      });
    }

    // ---- Eventbrite food & drink ----
    await page.goto("https://www.eventbrite.com/d/ca--san-francisco/food-drink/");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(3000);

    const ebUrls: string[] = await page.evaluate(() =>
      [...new Set(
        Array.from(document.querySelectorAll("a[href]"))
          .map((a) => (a as HTMLAnchorElement).href)
          .filter((h) => h.includes("eventbrite.com/e/")),
      )],
    );

    for (const url of ebUrls.slice(0, 8)) {
      try {
        await page.goto(url);
        await page.waitForLoadState("networkidle");
        const detail = await stagehand.extract(DETAIL_PROMPT, detailSchema);
        if (detail.likelihood >= 30) {
          results.push({ ...detail, url });
        }
      } catch { /* skip */ }
    }
  } catch (e) {
    console.error("Scraping stopped early:", e instanceof Error ? e.message : String(e));
  } finally {
    results.sort((a, b) => b.likelihood - a.likelihood);
    try { await stagehand.close(); } catch { /* ignore */ }
  }

  const topEvents = results.filter((e) => e.likelihood >= threshold);
  console.log(`Found ${results.length} events total, ${topEvents.length} at or above ${threshold}%`);

  if (topEvents.length > 0 && recipient) {
    const resend = new Resend(resendApiKey);
    const from = process.env["RESEND_FROM_EMAIL"] ?? "Free Food SF <onboarding@resend.dev>";
    const dateLabel = new Date().toLocaleDateString("en-US", {
      weekday: "long",
      month: "short",
      day: "numeric",
    });

    await resend.emails.send({
      from,
      to: recipient,
      subject: `🍕 ${topEvents.length} free food events in SF this week — ${dateLabel}`,
      html: buildEmail(topEvents, threshold),
    });

    console.log(`Email sent to ${recipient}`);
  }

  return {
    timestamp: new Date().toISOString(),
    eventsFound: results.length,
    eventsAboveThreshold: topEvents.length,
    emailSent: topEvents.length > 0 && Boolean(recipient),
    events: topEvents,
  };
});

function buildEmail(events: ScoredEvent[], threshold: number): string {
  const rows = events
    .map(
      (e) => `
      <tr>
        <td style="padding:14px 16px; border-bottom:1px solid #e5e7eb; vertical-align:top;">
          <div style="font-weight:600; color:#111827;">${e.name}</div>
          <div style="font-size:13px; color:#6b7280; margin-top:3px;">${e.timeAndLocation}</div>
          ${e.foodAndDrinks ? `<div style="font-size:13px; color:#059669; margin-top:4px;">🍽 ${e.foodAndDrinks}</div>` : ""}
          <div style="font-size:12px; color:#9ca3af; margin-top:4px; font-style:italic;">${e.reasoning}</div>
        </td>
        <td style="padding:14px 16px; border-bottom:1px solid #e5e7eb; text-align:center; vertical-align:top; white-space:nowrap;">
          <span style="background:#dcfce7; color:#166534; font-weight:700; font-size:14px; padding:3px 8px; border-radius:9999px;">
            ${e.likelihood}%
          </span>
        </td>
        <td style="padding:14px 16px; border-bottom:1px solid #e5e7eb; text-align:right; vertical-align:top; white-space:nowrap;">
          <a href="${e.url}" style="background:#16a34a; color:#fff; text-decoration:none; padding:6px 14px; border-radius:6px; font-size:13px; font-weight:600;">
            View →
          </a>
        </td>
      </tr>`,
    )
    .join("");

  return `
<!DOCTYPE html>
<html>
<body style="margin:0; padding:0; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; background:#f9fafb;">
  <div style="max-width:640px; margin:40px auto; background:#fff; border-radius:12px; overflow:hidden; box-shadow:0 1px 3px rgba(0,0,0,0.1);">

    <div style="background:#16a34a; padding:28px 32px;">
      <h1 style="margin:0; color:#fff; font-size:22px;">🍕 Free Food SF</h1>
      <p style="margin:6px 0 0; color:#bbf7d0; font-size:14px;">
        ${events.length} event${events.length !== 1 ? "s" : ""} with ≥${threshold}% chance of free food this week
      </p>
    </div>

    <table style="width:100%; border-collapse:collapse;">
      <thead>
        <tr style="background:#f3f4f6;">
          <th style="padding:10px 16px; text-align:left; font-size:12px; color:#6b7280; font-weight:600; text-transform:uppercase; letter-spacing:.05em;">Event</th>
          <th style="padding:10px 16px; text-align:center; font-size:12px; color:#6b7280; font-weight:600; text-transform:uppercase; letter-spacing:.05em;">Odds</th>
          <th></th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>

    <div style="padding:20px 32px; background:#f9fafb; text-align:center; font-size:12px; color:#9ca3af;">
      Powered by Browserbase · Sources: lu.ma/sf, Eventbrite SF
    </div>
  </div>
</body>
</html>`;
}
