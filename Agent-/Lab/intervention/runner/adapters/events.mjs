// Keep the native message and usage in the trace. Only the derived fields
// below are consumed by the shared experiment loop.
export function response({message,usage=message.usage,error},toolType) {
  const input=usage?.input??usage?.inputTokens;
  const parts=message.content??[];
  return {
    message,usage,
    inputTokens:input==null?null:input+(usage.cacheRead??usage.cacheReadTokens??0)+(usage.cacheWrite??usage.cacheWriteTokens??0),
    outputTokens:usage?.output??usage?.outputTokens??null,
    answer:parts.filter(p=>p.type==="text").map(p=>p.text).join("\n"),
    firstCallId:parts.find(p=>p.type===toolType)?.id??null,
    stopReason:message.stopReason,
    errorMessage:message.errorMessage??message.error?.message??error?.message
  };
}

export function action(callId,name,args) {
  return {callId,name,args,
    target:args?.path??args?.file_path??args?.query??args?.command??args?.url??args?.pattern??args};
}
