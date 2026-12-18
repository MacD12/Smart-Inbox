import mongoose from 'mongoose';

/**
 * Credentials saved from the dashboard (for example the Gmail refresh token from "Connect Gmail").
 * Never returned by any API route.
 */
const secretSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    value: { type: String, required: true },
    meta: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
  },
  { timestamps: true },
);

export const Secret = mongoose.model('Secret', secretSchema);
