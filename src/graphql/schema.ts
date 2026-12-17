export const typeDefs = `#graphql
  enum Role {
    USER
    ADMIN
  }

  type PageInfo {
    hasNextPage: Boolean!
    endCursor: String
  }

  type User {
    id: ID!
    email: String!
    name: String!
    bio: String
    role: Role!
    createdAt: String!
    posts(limit: Int, cursor: String): PostConnection!
  }

  type Post {
    id: ID!
    title: String!
    content: String!
    authorId: ID!
    author: User
    tags: [String!]!
    published: Boolean!
    createdAt: String!
    updatedAt: String!
    comments(limit: Int, cursor: String): CommentConnection!
  }

  type Comment {
    id: ID!
    postId: ID!
    authorId: ID!
    author: User
    content: String!
    createdAt: String!
  }

  type PostEdge {
    node: Post!
    cursor: String!
  }

  type PostConnection {
    edges: [PostEdge!]!
    pageInfo: PageInfo!
  }

  type CommentEdge {
    node: Comment!
    cursor: String!
  }

  type CommentConnection {
    edges: [CommentEdge!]!
    pageInfo: PageInfo!
  }

  input CreatePostInput {
    title: String!
    content: String!
    authorId: ID!
    tags: [String!]
    published: Boolean
  }

  input UpdatePostInput {
    title: String
    content: String
    tags: [String!]
    published: Boolean
  }

  input AddCommentInput {
    postId: ID!
    authorId: ID!
    content: String!
  }

  type Query {
    post(id: ID!): Post
    posts(limit: Int, cursor: String): PostConnection!
    user(id: ID!): User
  }

  type Mutation {
    createPost(input: CreatePostInput!): Post!
    updatePost(id: ID!, input: UpdatePostInput!): Post
    deletePost(id: ID!): Boolean!
    addComment(input: AddCommentInput!): Comment!
  }
`;
