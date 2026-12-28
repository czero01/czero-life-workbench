import React from 'react';
import { BookOpen, Bot, ChefHat, Dumbbell, Inbox, Layers, Palmtree, PawPrint, Target, Wallet } from 'lucide-react';

export const packIcons = {
  'core-focus': Target, 'core-inbox': Inbox,
  'pack-chef': ChefHat, 'pack-fitness': Dumbbell, 'pack-learning': BookOpen,
  'pack-travel': Palmtree, 'pack-pet': PawPrint, 'pack-finance': Wallet, 'core-jarvis': Bot
};

export function PackMark({ id }: { id: string }) {
  if (id === 'core-focus' || id === 'core-review' || id === 'core-inbox') {
    return <span className={'buddy ' + id} aria-hidden="true"><i /><b /></span>;
  }
  const Icon = packIcons[id as keyof typeof packIcons] ?? Layers;
  return <span className="pack-icon" aria-hidden="true"><Icon size={19} /></span>;
}
