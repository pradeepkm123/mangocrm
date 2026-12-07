import mongoose from 'mongoose';
import env from './env.js';
import { logger } from '../utils/logger.js';

let memoryServer = null;

export async function connectDb(uri) {
  let target = uri || env.MONGO_URI;
  if (!target) {
    if (env.isProd || env.USE_MEMORY_DB !== 'true') throw new Error('MONGO_URI is required');
    const { MongoMemoryReplSet } = await import('mongodb-memory-server');
    memoryServer = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    target = memoryServer.getUri('crm');
    logger.warn('MONGO_URI not set: using an in-memory MongoDB. Data is lost on restart.');
  }
  mongoose.set('strictQuery', true);
  await mongoose.connect(target);
  logger.info({ db: mongoose.connection.name }, 'MongoDB connected');
  return mongoose.connection;
}

export async function disconnectDb() {
  await mongoose.disconnect();
  if (memoryServer) await memoryServer.stop();
  memoryServer = null;
}
