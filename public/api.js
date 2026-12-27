/** Call the server. Throws an Error whose message can be shown to the user. */
export const api = async (path, options) => {
  const response = await fetch(path, options).catch(() => {
    throw new Error("The server is not answering. Is the container still running?");
  });
  if (!response.ok) {
    const { detail } = await response.json().catch(() => ({}));
    throw new Error(typeof detail === "string" ? detail : `The server answered with error ${response.status}.`);
  }
  return response.status === 204 ? null : response.json();
};
