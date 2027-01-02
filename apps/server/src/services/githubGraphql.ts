export type GhRunner = (args: string[]) => Promise<unknown>;

export async function graphql<T>(gh: GhRunner, query: string, variables: Record<string, string | boolean | number>) {
  const result = await gh(['graphql', '-f', 'query=' + query,
    ...Object.entries(variables).flatMap(([key, value]) => [typeof value === 'string' ? '-f' : '-F', key + '=' + value]),
  ]) as { data?: T; errors?: { message: string }[] };
  if (result.errors?.length) throw new Error(result.errors[0].message);
  if (!result.data) throw new Error('GitHub did not return a result.');
  return result.data;
}
