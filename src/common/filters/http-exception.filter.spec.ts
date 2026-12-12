import { ArgumentsHost, BadRequestException } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { HttpExceptionFilter } from './http-exception.filter.js';

describe('HttpExceptionFilter', () => {
  const request = { method: 'GET', path: '/api/v1/health/ready' };
  let response: {
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
  };
  let logger: { error: ReturnType<typeof vi.fn> };
  let filter: HttpExceptionFilter;
  let host: ArgumentsHost;

  beforeEach(() => {
    response = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    logger = { error: vi.fn() };
    filter = new HttpExceptionFilter(logger as unknown as Logger);
    host = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ArgumentsHost;
  });

  it('does not expose internal error details or stack traces', () => {
    filter.catch(new Error('database password should not be returned'), host);

    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'An unexpected error occurred',
      }),
    );
    expect(JSON.stringify(response.json.mock.calls[0][0])).not.toContain(
      'password',
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ errorName: 'Error' }),
      'Request failed',
    );
  });

  it('preserves safe validation messages from HTTP exceptions', () => {
    filter.catch(
      new BadRequestException({
        statusCode: 400,
        message: ['PORT must be an integer number'],
        error: 'Bad Request',
        stack: 'must not be returned',
      }),
      host,
    );

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        error: 'Bad Request',
        message: ['PORT must be an integer number'],
      }),
    );
    expect(JSON.stringify(response.json.mock.calls[0][0])).not.toContain(
      'stack',
    );
  });
});
