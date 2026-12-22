import { redirect } from "next/navigation";
import { ROUTES } from "@/core/constants";
import { isSetUp } from "@/modules/setup";

/** For the pages that only make sense once the instance is set up (login, invite, …): else the setup. */
export async function requireSetUp(): Promise<void> {
  if (!(await isSetUp())) redirect(ROUTES.setup);
}
