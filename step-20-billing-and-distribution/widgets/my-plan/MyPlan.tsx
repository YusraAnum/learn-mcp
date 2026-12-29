// The screen for get_my_plan: the plan, and how much of the month is used. No
// payment here: it only says that the user can ask for another plan in the chat.
import type { MyPlanOutput } from "../../src/tools/plan-output.ts";
import { KpiCard, KpiRow } from "../library/KpiCard.tsx";
import { Message, Screen } from "../library/Screen.tsx";
import { useToolApp } from "../library/use-tool-app.ts";

const whole = (n: number) => n.toLocaleString("en-US");
const longDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { day: "numeric", month: "long", timeZone: "UTC" });

export function MyPlan() {
  const { data, error } = useToolApp<MyPlanOutput>("stockroom-my-plan");
  if (error) return <Message kind="error">{error}</Message>;
  if (!data) return <Message kind="loading">Looking up your plan…</Message>;
  const { planName, used, limit, left, resetsOn, status, renewsOn, endsOn, bigReportCalls, canChange } = data;
  return (
    <Screen title={`${planName} plan`} note={<>For your whole company. The count starts again on {longDate(resetsOn)}.</>}>
      <KpiRow>
        <KpiCard title="Calls used this month" value={whole(used)} note={`of ${whole(limit)}`} />
        <KpiCard title="Left" value={whole(left)} />
      </KpiRow>
      <progress value={Math.min(used, limit)} max={limit} aria-label={`${whole(used)} of ${whole(limit)} calls used`} />
      {left === 0 && <p role="alert"><strong>This month's calls are used up.</strong> Most questions wait until {longDate(resetsOn)}.</p>}
      {status === "past_due" && <p className="error" role="alert">The last payment didn't go through. Stripe is trying again.</p>}
      {status === "unpaid" && <p className="error" role="alert">The last payment failed, so the paid plan is paused.</p>}
      {endsOn ? <p>Cancelled: the plan ends on {longDate(endsOn)}.</p> : renewsOn && <p>Renews on {longDate(renewsOn)}.</p>}
      <p className="muted">A sales report of a year or more counts as {bigReportCalls} calls.{canChange && " To change plan, ask for it in the chat."}</p>
    </Screen>
  );
}
