// SPDX-License-Identifier: AGPL-3.0-only
//! The end of a stream whose call is over.

use futures::{Stream, StreamExt as _};
use tokio_util::sync::CancellationToken;

/// `stream`, ending at the latest once `over` fires.
///
/// wRPC leaves a stream *pending* for good when its call is cut before the
/// stream's end arrived, so that nobody takes half of one for the whole.
/// Whoever only waits on the stream then waits forever, and what it holds (a
/// child process, a store's task, a caller's reply) stays with it. This is
/// for those: `over` is fired when the call's I/O has ended, however it did.
///
/// The price is that a cut stream ends like a whole one here. A consumer to
/// whom the difference matters needs a mark of its own in what the stream
/// carries (a completion's last frame is one), or the call's own outcome.
///
/// What had already arrived is given first: `over` is looked at only when
/// the stream has nothing ready.
pub fn until_over<S>(
    stream: S,
    over: CancellationToken,
) -> impl Stream<Item = S::Item> + Send + 'static
where
    S: Stream + Send + 'static,
{
    let mut stream = Box::pin(stream.fuse());
    let mut over = Box::pin(over.cancelled_owned());
    futures::stream::poll_fn(move |cx| {
        use core::future::Future as _;
        use core::task::Poll;
        match stream.as_mut().poll_next(cx) {
            Poll::Pending if over.as_mut().poll(cx).is_ready() => Poll::Ready(None),
            polled => polled,
        }
    })
    .fuse()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn what_arrived_comes_before_the_end() {
        let over = CancellationToken::new();
        over.cancel();
        let cut = futures::stream::iter([1, 2]).chain(futures::stream::pending());
        let got: Vec<i32> = until_over(cut, over).collect().await;
        assert_eq!(got, [1, 2]);
    }
}
