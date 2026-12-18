import mongoose from 'mongoose';

/** Work items created from messages ("please change the logo" -> task). */
const taskSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation' },
    contact: { type: mongoose.Schema.Types.ObjectId, ref: 'Contact' },
    priority: { type: String, enum: ['low', 'normal', 'high'], default: 'normal' },
    status: { type: String, enum: ['todo', 'in_progress', 'done'], default: 'todo' },
    assignee: String,
  },
  { timestamps: true },
);

export const Task = mongoose.model('Task', taskSchema);
