import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Logger } from 'nestjs-pino';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<Request>();
    const response = context.getResponse<Response>();
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        {
          statusCode: status,
          method: request.method,
          path: request.path,
          errorName:
            exception instanceof Error ? exception.name : 'UnknownError',
        },
        'Request failed',
      );
    }

    const exceptionResponse =
      exception instanceof HttpException ? exception.getResponse() : undefined;
    const responseObject =
      typeof exceptionResponse === 'object' && exceptionResponse !== null
        ? exceptionResponse
        : undefined;
    const message =
      typeof exceptionResponse === 'string'
        ? exceptionResponse
        : responseObject && 'message' in responseObject
          ? responseObject.message
          : exception instanceof HttpException
            ? exception.message
            : 'An unexpected error occurred';
    const error =
      responseObject &&
      'error' in responseObject &&
      typeof responseObject.error === 'string'
        ? responseObject.error
        : status >= HttpStatus.INTERNAL_SERVER_ERROR
          ? 'Internal Server Error'
          : HttpStatus[status];

    response.status(status).json({
      statusCode: status,
      error,
      message,
      path: request.path,
      timestamp: new Date().toISOString(),
    });
  }
}
