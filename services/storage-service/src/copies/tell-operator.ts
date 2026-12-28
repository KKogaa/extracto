import type { OperatorNotice } from '../services/alert-channel';

export async function tellOperator(notice: OperatorNotice, text: string): Promise<void> {
  try {
    await notice.send(text);
  } catch (error) {
    console.error(`The operator was not told "${text}":`, (error as Error).name);
  }
}
