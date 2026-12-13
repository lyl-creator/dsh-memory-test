// Resolve after playback: the provider is observed on the actual Web model calls.
export function independentJudge(id, tested, create) {
  if (!id) return create();
  const failed = reason => {
    console.warn(reason);
    return async () => ({ error: true, judgeError: reason });
  };
  const slash = id.indexOf('/');
  const providers = new Set(tested.map(item => item.split('/')[0]));
  if (!tested.length || (slash < 0 && providers.size !== 1)) {
    return failed('无法核实被测模型或服务商，未调用裁判。请检查模型记录。');
  }
  const provider = slash < 0 ? [...providers][0] : id.slice(0, slash);
  const model = slash < 0 ? id : id.slice(slash + 1);
  if (tested.some(name => name.slice(name.indexOf('/') + 1).toLowerCase() === model.toLowerCase())) {
    return failed('裁判与被测模型相同，未自动回退。请更换裁判后重新评分。');
  }
  const ask = create({ provider, model });
  let unavailable;
  return async prompt => {
    if (unavailable) return unavailable();
    let result;
    try {
      result = await ask(prompt);
    } catch {
      unavailable = failed('无法启用指定裁判模型。请检查模型 ID 和服务商权限后重新评分。');
      return unavailable();
    }
    const calls = result?.records?.filter(c => c.type === 'call' && c.purpose === 'conversation') ?? [];
    if (result?.error || !calls.length || !calls.every(c => c.model === model && c.provider === provider)) {
      unavailable = failed('指定裁判调用失败或实际模型不符。已停止裁判调用，剩余题目待复核。');
      return unavailable();
    }
    return result;
  };
}
