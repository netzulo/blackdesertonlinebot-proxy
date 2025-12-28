import winston from 'winston';

const { combine, timestamp, colorize, printf } = winston.format;

const format = combine(
  timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  colorize({ all: true }),
  printf(({ level, message, timestamp }) => `${timestamp} ${level}: ${message}`)
);

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format,
  transports: [new winston.transports.Console()]
});
