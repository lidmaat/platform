import { expect, test } from "./helpers";

// Choosing many places without a seat: typing the number, and pressing faster than the server answers.

test("a number of places is typed, or pressed up quickly, and sent once", async ({ page, browser, baseURL }) => {
  const post = async (path: string, data: object) => {
    const res = await page.request.post(`/api/v1${path}`, { headers: { origin: baseURL! }, data });
    expect(res.ok(), await res.text()).toBe(true);
    return (await res.json().catch(() => ({}))) as { id: string; slug: string };
  };
  const year = new Date().getFullYear() + 1;
  const { id, slug } = await post("/events", { title: { nl: "Schoolvoorstelling" } });
  await post(`/events/${id}/ticket-types`, { name: { nl: "Leerling" }, pricing: "free" });
  const date = await post(`/events/${id}/performances`, { startsAt: `${year}-06-04T10:00:00+02:00`, capacity: 9 });
  await post(`/events/${id}/status`, { status: "published" });

  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const buyer = await context.newPage();
  const sent: number[] = [];
  buyer.on("request", (r) => {
    if (r.url().endsWith("/cart/places")) sent.push((r.postDataJSON() as { quantity: number }).quantity);
  });
  await buyer.goto(`/e/${slug}/${date.slug}`);
  const number = buyer.getByRole("textbox", { name: "Aantal Leerling" });
  const order = buyer.getByRole("link", { name: "Naar afrekenen" }).first();

  await number.fill("4");
  await expect(order).toHaveAttribute("href", /checkout/);
  const more = buyer.getByRole("button", { name: "Een Leerling meer" });
  for (let i = 0; i < 3; i++) await more.click({ delay: 0 });
  await expect(number).toHaveValue("7");
  await expect(order).toHaveAttribute("href", /checkout/);
  expect(sent).toEqual([4, 7]);

  // Nine places: no more than that, typed or pressed.
  await number.fill("50");
  await expect(number).toHaveValue("9");
  await expect(buyer.getByText("Je kunt er nu hoogstens 9 nemen.").first()).toBeVisible();
  await expect(more).toHaveAttribute("aria-disabled", "true");
  await expect(order).toHaveAttribute("href", /checkout/);
  expect(sent).toEqual([4, 7, 9]);
  await context.close();
});
