import type { NextConfig } from 'next';

const appUrlHost = (() => {
  try {
    return process.env.APP_URL ? new URL(process.env.APP_URL).hostname : undefined;
  } catch {
    return undefined;
  }
})();

const nextConfig: NextConfig = {
  devIndicators: false,
  allowedDevOrigins: [
    'localhost',
    '127.0.0.1',
    '**.run.app',
    '**.googleusercontent.com',
    '**.google.com',
    ...(appUrlHost ? [appUrlHost] : []),
  ],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
