export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function fail(status, code, message) {
  throw new HttpError(status, code, message);
}

export function body(schema) {
  return (req, res, next) => {
    req.input = schema.parse(req.body);
    next();
  };
}

export function send(res, data, status = 200) {
  res.status(status).json({ data });
}
