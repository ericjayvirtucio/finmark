import type { RequestHandler } from "express";

import { ApiError, apiErrorCodes } from "../errors/api-error.js";

export const notFoundHandler: RequestHandler = (_request, _response, next) => {
  next(
    new ApiError({
      code: apiErrorCodes.routeNotFound,
      message: "The requested endpoint does not exist.",
      statusCode: 404,
    }),
  );
};
