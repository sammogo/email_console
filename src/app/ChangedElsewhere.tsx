/** Explains why a page that is out of date did nothing, and leads to the customer as she is now. */
export function ChangedElsewhere({ current }: { current: { id: string } | undefined }) {
  return (
    <p role="alert" className="error">
      {current ? (
        <>
          Nothing was done, because the email address of this customer was changed on another
          device. <a href={`#/customers/${current.id}`}>Show this customer</a>
        </>
      ) : (
        'Nothing was done, because this customer was deleted on another device.'
      )}
    </p>
  );
}
