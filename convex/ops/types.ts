import type { ReadCtx, WriteCtx } from "../model/context";
import type { Json } from "../lib/request";

export type OpInput = {
  params: Record<string, string>;
  query: Record<string, string>;
  body: Json;
};

export type QueryOp = (ctx: ReadCtx, input: OpInput) => Promise<unknown>;
export type MutationOp = (ctx: WriteCtx, input: OpInput) => Promise<unknown>;
