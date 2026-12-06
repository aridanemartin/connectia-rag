import { InvalidStateTransitionError } from "../documents/document.types.js";
import {
  PersistenceConflictError,
  PersistenceNotFoundError,
} from "../shared/errors.js";
import { AppError } from "./errors.js";

// Translations of domain errors raised by the admin routes into HTTP errors.

export function invalidBody(): AppError {
  return new AppError(
    400,
    "SOURCE_BODY_INVALID",
    "Los datos de la Fuente no son válidos.",
  );
}

export function notFound(): AppError {
  return new AppError(
    404,
    "SOURCE_NOT_FOUND",
    "No se ha encontrado la Fuente.",
  );
}

export function mapAdminError(error: unknown): never {
  if (error instanceof AppError) {
    throw error;
  }
  if (error instanceof PersistenceConflictError) {
    throw new AppError(
      409,
      "SOURCE_ALREADY_REGISTERED",
      "La Fuente ya está registrada.",
    );
  }
  if (error instanceof PersistenceNotFoundError) {
    throw notFound();
  }
  throw error;
}

export function mapVersionError(error: unknown, preview = false): never {
  if (error instanceof AppError) throw error;
  if (error instanceof PersistenceNotFoundError) {
    throw new AppError(
      404,
      "VERSION_NOT_FOUND",
      "No se ha encontrado la versión del documento.",
    );
  }
  if (error instanceof InvalidStateTransitionError) {
    throw new AppError(
      409,
      preview ? "VERSION_NOT_PREVIEWABLE" : "VERSION_NOT_READY",
      preview
        ? "La versión del documento no se puede previsualizar."
        : "La versión del documento no está lista para activar.",
    );
  }
  throw error;
}
