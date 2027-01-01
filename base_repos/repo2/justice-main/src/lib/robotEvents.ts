export type RobotCompanionCommand =
  | 'dance'
  | 'dual_dance'
  | 'call_friend'
  | 'coffee_break'
  | 'transform_bird'
  | 'normal_form'
  | 'dismiss_friend'
  | 'fight_trex'
  | 'fight_boss'
  | 'fight_crow'
  | 'fight_elephant';

export interface RobotCommandEventDetail {
  action: RobotCompanionCommand;
  withFriend?: boolean;
  durationMs?: number;
}

export const ROBOT_COMMAND_EVENT = 'justice-robot-command';

export function dispatchRobotCommand(detail: RobotCommandEventDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<RobotCommandEventDetail>(ROBOT_COMMAND_EVENT, { detail }));
}
