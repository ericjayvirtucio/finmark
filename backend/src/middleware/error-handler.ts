import type { ErrorRequestHandler } from "express";

import { ApiError, apiErrorCodes } from "../errors/api-error.js";

export const errorHandler: ErrorRequestHandler = (
  error: unknown,
  request,
  response,
  next,
) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  const requestId = String(request.id);

  if (error instanceof ApiError) {
    request.log.warn(
      {
        err: error,
        code: error.code,
        statusCode: error.statusCode,
      },
      "API request rejected",
    );

    response.status(error.statusCode).json({
      error: {
        code: error.code,
        message: error.message,
        requestId,
      },
    });

    return;
  }

  request.log.error(
    {
      err: error,
      code: apiErrorCodes.internalError,
      statusCode: 500,
    },
    "Unexpected API error",
  );

  response.status(500).json({
    error: {
      code: apiErrorCodes.internalError,
      message: "An unexpected error occurred.",
      requestId,
    },
  });
};
