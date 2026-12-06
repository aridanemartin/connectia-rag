import type { Server } from "node:http";
import type { Express } from "express";
import type { AppDependencies } from "./api/api.types.js";
import type { Composition } from "./composition/composition.types.js";
import type { AppConfig } from "./config/config.types.js";
import type { ActivityTracking } from "./shared/shared.types.js";

export type CompositionFactory = (config: AppConfig) => Composition;

export type ApplicationFactory = (
  dependencies: Partial<AppDependencies>,
) => Express;

export interface StartServerOptions {
  config?: AppConfig;
  createComposition?: CompositionFactory;
  createApplication?: ApplicationFactory;
  registerSignalHandlers?: boolean;
  shutdownTimeoutMs?: number;
  shutdownAbortGraceMs?: number;
}

export interface RunningServer {
  server: Server;
  composition: Composition;
  activity: ActivityTracking;
  shutdown(): Promise<void>;
}

export interface DirectExecutionInput {
  importMetaMain: boolean | undefined;
  moduleUrl: string;
  argvEntry: string | undefined;
}
