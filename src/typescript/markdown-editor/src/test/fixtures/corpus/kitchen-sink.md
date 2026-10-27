---
id: 01J9K0000000000000000000AA
title: Plan
tags: [a, b]
---

# Title

A body.

# Heading one

## Heading two

### Heading three

#### Heading four

##### Heading five

###### Heading six

A paragraph under the last heading.

A paragraph with **bold**, *italic*, `code`, ~~strike~~ and a [link](https://example.com).

Marks nest: ***bold italic***, **bold with *italic* inside**, [a **bold** link](https://example.com/a "With a title") and `code` after **bold**.

A third paragraph, with an autolink: <https://example.com/plain>.

* A bullet
* Another bullet
  * Nested under it
    * Deeper still

Between the bullets.

- A dash
- Another dash

1. First
2. Second
   1. Nested numbered
   2. And again

Between the lists.

1) Parenthesised
2) Numbers

Between again.

5. Starting at five
6. Six

- [ ] A task
- [x] A task done
  - [ ] A nested task

Between the tasks.

* [ ] A star task

* [x] Loose, with space between

Text after.

a. Alpha
b. Beta
   1. Numbered inside
   2. Two

Between.

A) Upper with a parenthesis
B) Second

Between again.

c) From c
d) And d

Between once more.

A.  An upper letter with two spaces
B.  And its second

| Column A | Column B | Column C |
| --- | --- | --- |
| plain | **bold** | `code` |
| [link](https://example.com) | [[Note]] | $x$ |

After the table.

|  |  |
| --- | --- |
| a table | without a header row |
| written | under an empty one |

After the table.

> A quotation, one line long.

> A quote of two paragraphs.
>
> The second one.

> Outer
>
> > Inner, nested.

> [!note] Title
> The body.

> [!WARNING]-
> Folded, no title.

> [!tip] Spaced
>
> First paragraph.
>
> Second.

> [!info]

> [!question]+ A **bold** title
> * one
> * two

> [!example] Nested
> > [!quote] Inner
> > Said.

> [!caution] An alias of warning
> Careful.

> [!faq]- An alias of question, folded
> Asked often.

```ts
const answer: number = 42
```

```src/lib.rs
fn main() {
    println!("hi");
}
```

```src/lib.rs#L2-L3
    println!("hi");
}
```

````md
```
a fence inside a fence
```
````

Text after.

* A list item holding a fence:

  ```ts
  const inList = true
  ```

* And another item.

> A quote holding a fence:
>
> ```py
> in_quote = True
> ```

> [!note] A callout holding a fence
> ```rust
> let in_callout = true;
> ```

A claim[^1] and another[^note].

[^1]: The first.

[^note]: The second.

Several blocks[^long].

[^long]: First paragraph.

    Second paragraph, indented under it.

    * and a list

Euler: $e^{i\pi} + 1 = 0$, and $x_1$.

$$
\int_0^1 x\,dx = \tfrac12
$$

$$x^2 + y^2$$

Display inside a paragraph: $$a = b$$ here.

A price is text: it costs $5 and $10, and $ 3$ too.

![[diagram.png]]

![[diagram.png|200]] beside ![[Note]]

![[Note#Heading|Shown]] and ![[#Local]]

![[src/lib.rs#L2-L3]]

See [[note]] here.

Aliased [[folder/Note Name|shown text]] and [[note#Heading]].

Same note: [[#Heading]], block [[note#^abc-1]].

**[[bold link]]** and *[[em|alias]]*

![alt](a.png)

![A picture](dir/my%20pic.png "Its title")

![sized|200](a.png) and ![both|200x100](b.png)

An image ![inline](i.png) within text.

The [quick]{.adjective} fox, [a *b*]{#x .y key="v w" k2=v} and [a link](url).

A [word]{.note #n1 key="v"} here.

Above the rule.

---

Below the rule.

---

And another.

One paragraph.

 

 

Two blank lines kept above this one.

a -> b, and x < y > z

Use <T> for a type, or <div> as text

a <= b >= c
