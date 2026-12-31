import type { Amount } from "./evaluation/amounts";
import type { ObjectPredicate } from "./evaluation/predicates";
import type { ObjectId } from "./ids";
import { manaValue, type ManaCost } from "./mana";

// model/costs.ts
type CostComponentOf<A> =
    | Readonly<{ kind: "mana"; cost: ManaCost }>
    | Readonly<{ kind: "tapSelf" }>
    | Readonly<{ kind: "sacrificeSelf" }>
    | Readonly<{ kind: "payLife"; amount: A }>
    | Readonly<{
          kind: "sacrifice";
          /** Already assumes that it is limited to permanents you control on the battlefield */
          what?: ObjectPredicate;
          amount: A;
          bindAs?: string;
      }>
    | Readonly<{ kind: "discard"; what?: ObjectPredicate; amount: A; bindAs?: string }>
    | Readonly<{ kind: "optional"; bindAs: string; prompt: string; cost: readonly CostComponentOf<A>[] }>;

export type CostComponent = CostComponentOf<Amount>; // what cards declare
export type NonManaCost = Exclude<CostComponent, { kind: "mana" }>;
export type ResolvedCostComponent = Exclude<CostComponentOf<number>, { kind: "optional" | "mana" }>; // what TotalCost and payCosts see
export type Cost = readonly CostComponent[];
export type ResolvedCost = readonly ResolvedCostComponent[];
export const costHasChoice = (cost: CostComponentOf<any>["kind"]) => {
    return cost === "discard" || cost === "sacrifice";
};

export type TotalCost = Readonly<{
    mana: ManaCost | null;
    components: ResolvedCost;
    changes: readonly { source: ObjectId; sourceName: string }[]; // which effects altered it
}>;

export const totalManaValue = (cost: Cost | null): number =>
    cost ? cost.reduce((totalCost, currentCost) => (currentCost.kind === "mana" ? totalCost + manaValue(currentCost.cost) : totalCost), 0) : 0;
