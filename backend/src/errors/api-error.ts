export const apiErrorCodes = {
  invalidRequest: "INVALID_REQUEST",
  authenticationFailed: "AUTHENTICATION_FAILED",
  authenticationRequired: "AUTHENTICATION_REQUIRED",
  tenantAccessDenied: "TENANT_ACCESS_DENIED",
  routeNotFound: "ROUTE_NOT_FOUND",
  internalError: "INTERNAL_ERROR",
} as const;

export type ApiErrorCode = (typeof apiErrorCodes)[keyof typeof apiErrorCodes];

type ApiErrorOptions = {
  code: ApiErrorCode;
  message: string;
  statusCode: number;
};

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly statusCode: number;

  constructor(options: ApiErrorOptions) {
    super(options.message);

    this.name = "ApiError";
    this.code = options.code;
    this.statusCode = options.statusCode;
  }
}
