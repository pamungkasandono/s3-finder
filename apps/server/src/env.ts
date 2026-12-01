import dotenv from 'dotenv';

if (process.env.DESKTOP_MODE !== 'true') {
  dotenv.config();
}
