import { runSqlAnswerFlow } from "../services/sqlAnswerFlow.js";

export async function chatWithDb({ message, history }) {
  const { answerText, sql, rows, columns, chart, meta } = await runSqlAnswerFlow({
    question: message,
    history,
  });

  return {
    assistant: {
      text: answerText,
      sql,
      data: rows && columns ? { columns, rows } : null,
      chart,
      meta,
    },
  };
}
